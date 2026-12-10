import "server-only"

import { revalidatePath } from "next/cache"

import { recordAuditLog } from "@/lib/audit/log"
import { CARGO_BOX_TYPE_LABELS } from "@/lib/constants/cargo-box-type"
import { DROPOFF_TYPE_LABELS } from "@/lib/constants/dropoff-type"
import { buildDispatchInfo, matchRouteMemo, sortMemos } from "@/lib/memos"
import { createAdminClient } from "@/lib/supabase/admin"
import type { DispatchRow } from "@/lib/supabase/database.types"
import { callTelegram } from "@/lib/telegram/bot"
import type { ParsedDispatch } from "@/lib/telegram/parse-dispatch"

type Admin = ReturnType<typeof createAdminClient>

const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`
const won = (n: number) => n.toLocaleString("ko-KR")

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/**
 * 배차 한 건 저장(텔레그램). 차량 정보에 없는 차량이면 번호·차주·연락처만 목록에 추가하고,
 * 등록 요약(+[취소]) 뒤에 거래처에 보낼 글과 기사에게 보낼 글(배차메모)을 이어서 보낸다.
 * 성공하면 배차 id, 실패하면 null(실패 안내는 이미 보냄).
 */
export async function saveDispatch(chatId: number, d: ParsedDispatch): Promise<string | null> {
  const supabase = createAdminClient()

  // 차량 정보에 없는 차량이면 번호·차주·연락처만 목록에 추가한다(차주 이름이 있어야 차량을 등록할 수 있다).
  let addedVehicle = false
  if (!d.vehicle_id && d.plate_no_snapshot && d.driver_name_snapshot) {
    const vehicleValues = {
      plate_no: d.plate_no_snapshot,
      driver_name: d.driver_name_snapshot,
      driver_phone: d.driver_phone_snapshot,
      // 차종·파렛수는 이 배차의 물량 정보라 차량 정보에는 넣지 않는다(사용자 요청)
    }
    const { data: vehicle, error: vehicleError } = await supabase
      .from("vehicles")
      .insert(vehicleValues)
      .select("id")
      .single()
    if (vehicle) {
      await recordAuditLog(supabase, {
        tableName: "vehicles",
        recordId: vehicle.id,
        action: "CREATE",
        afterData: vehicleValues,
      })
      d.vehicle_id = vehicle.id
      addedVehicle = true
      revalidatePath("/vehicles")
    } else {
      // 같은 번호가 휴지통에 있는 경우 등 — 배차는 차량 연결 없이 그대로 저장한다
      console.error("telegram vehicle insert failed", vehicleError)
    }
  }

  const { data: id, error } = await supabase.rpc("create_dispatch", {
    p_dispatch_date: d.dispatch_date,
    p_client_id: d.client_id,
    p_origin: d.origin,
    p_destination: d.destination,
    p_dropoff_type: d.dropoff_type,
    p_pallet_count: d.pallet_count,
    p_weight_ton: d.weight_ton,
    p_vehicle_id: d.vehicle_id,
    p_plate_no_snapshot: d.plate_no_snapshot,
    p_driver_name_snapshot: d.driver_name_snapshot,
    p_driver_phone_snapshot: d.driver_phone_snapshot,
    p_contact_name: d.contact_name,
    p_contact_phone: d.contact_phone,
    p_memo: d.memo,
    p_cargo_box_type: d.cargo_box_type,
    p_cargo_note: d.cargo_note,
    p_load_hour: d.load_hour ?? null,
    p_freight_amount: d.freight_amount,
    p_fee_amount: d.fee_amount,
  })
  if (error || !id) {
    await callTelegram("sendMessage", {
      chat_id: chatId,
      text: `⚠️ 저장하지 못했어요: ${error?.message ?? "알 수 없는 오류"}`,
    })
    return null
  }
  if (d.load_hour != null && d.load_minute) {
    // 분은 함수 밖 칸이라 따로 적는다(거래처 글을 만들기 전에)
    const { error: minuteError } = await supabase.from("dispatches").update({ load_minute: d.load_minute }).eq("id", id)
    if (minuteError) console.error("telegram load_minute update failed", minuteError)
  }
  revalidatePath("/")
  revalidatePath("/dispatches")

  const carSpec = [
    d.cargo_box_type ? CARGO_BOX_TYPE_LABELS[d.cargo_box_type] : null,
    d.pallet_count !== null ? `${d.pallet_count}파레트` : null,
  ].filter(Boolean)
  const cargo = [d.cargo_note, d.weight_ton !== null ? `${d.weight_ton}톤` : null].filter(Boolean)
  const vehicle = [d.plate_no_snapshot, d.driver_name_snapshot, d.driver_phone_snapshot].filter(Boolean)
  const driverPay = d.freight_amount !== null && d.fee_amount ? ` (기사 ${won(d.freight_amount - d.fee_amount)}원)` : ""
  const text = [
    `✅ 배차 등록 (${shortDate(d.dispatch_date)} · ${DROPOFF_TYPE_LABELS[d.dropoff_type]})`,
    `${d.origin} → ${d.destination}`,
    `거래처: ${[d.client_name, d.contact_name, d.contact_phone].filter(Boolean).join(" · ")}`,
    `운임 ${d.freight_amount !== null ? `${won(d.freight_amount)}원` : "-"}${d.fee_amount ? ` · 수수료 ${won(d.fee_amount)}원${driverPay}` : ""}`,
    vehicle.length > 0
      ? `차량: ${vehicle.join(" ")}${addedVehicle ? " (차량 정보에 새로 추가)" : d.vehicle_id ? "" : " (차량 정보에는 없음)"}`
      : null,
    carSpec.length > 0 ? `차종: ${carSpec.join(" · ")}` : null,
    cargo.length > 0 ? `물량: ${cargo.join(" · ")}` : null,
    d.memo ? `비고: ${d.memo}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n")
  await callTelegram("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: { inline_keyboard: [[{ text: "취소", callback_data: `cancel:dispatches:${id}` }]] },
  })

  try {
    await sendFollowUps(supabase, chatId, id)
  } catch (followError) {
    // 배차는 이미 저장됐다 — 보낼 글은 앱의 [거래처]·[차주 문자] 버튼으로도 만들 수 있다
    console.error("telegram dispatch follow-ups failed", followError)
  }
  return id
}

/**
 * 눌러서 복사하는 글. <pre>(코드 블록)는 폰에서 글 부분을 눌러도 전체가 복사되지 않아서
 * 여러 줄 <code>로 보낸다 — 글 아무 데나 누르면 전체가 복사된다.
 * 256자 이하면 [📋 전체 복사] 버튼도 붙인다(텔레그램 버튼 복사 한도).
 */
export function copyMessage(chatId: number, title: string, body: string): Record<string, unknown> {
  return {
    chat_id: chatId,
    text: `${escapeHtml(title)}\n<code>${escapeHtml(body)}</code>`,
    parse_mode: "HTML",
    ...(body.length <= 256
      ? { reply_markup: { inline_keyboard: [[{ text: "📋 전체 복사", copy_text: { text: body } }]] } }
      : {}),
  }
}

/** 거래처에 보낼 글(지금 저장된 배차 그대로). 기사 정보를 고친 뒤 다시 보낼 때도 쓴다. */
export async function sendClientText(supabase: Admin, chatId: number, dispatchId: string): Promise<DispatchRow | null> {
  const { data: row } = await supabase.from("dispatches").select("*").eq("id", dispatchId).single()
  if (!row) return null
  const dispatch = row as DispatchRow
  const clientWho = ["📤 거래처에게", dispatch.contact_name, dispatch.contact_phone].filter(Boolean).join(" · ")
  await callTelegram("sendMessage", copyMessage(chatId, clientWho, buildDispatchInfo(dispatch)))
  return dispatch
}

/** 거래처에 보낼 글 + 기사에게 보낼 글(경로가 맞는 배차메모, 없으면 고를 수 있게 버튼) */
async function sendFollowUps(supabase: Admin, chatId: number, dispatchId: string) {
  const dispatch = await sendClientText(supabase, chatId, dispatchId)
  if (!dispatch) return

  const { data: memos } = await supabase
    .from("memos")
    .select("id, title, body, client_id, pinned, sort_order, created_at")
    .eq("kind", "DISPATCH")
    .is("deleted_at", null)
  const mine = sortMemos((memos ?? []).filter((m) => m.client_id === null || m.client_id === dispatch.client_id))
  const driverWho = ["📤 기사에게", dispatch.driver_name_snapshot, dispatch.driver_phone_snapshot]
    .filter(Boolean)
    .join(" · ")
  const matchedId = matchRouteMemo(mine, dispatch.origin, dispatch.destination)
  const matched = mine.find((m) => m.id === matchedId)
  if (matched) {
    await callTelegram(
      "sendMessage",
      copyMessage(chatId, `${driverWho} (배차메모: ${matched.title})`, matched.body || matched.title)
    )
    return
  }
  const own = mine.filter((m) => m.client_id === dispatch.client_id).slice(0, 8)
  if (own.length === 0) {
    await callTelegram("sendMessage", {
      chat_id: chatId,
      text: `${driverWho}\n이 거래처의 배차메모가 없어요. 앱 › 메모 › 배차메모에 이 경로로 만들어 두면 다음부터 자동으로 붙어요.`,
    })
    return
  }
  await callTelegram("sendMessage", {
    chat_id: chatId,
    text: `${driverWho}\n경로가 맞는 배차메모가 없어요. 보낼 메모를 골라 주세요.`,
    reply_markup: {
      inline_keyboard: own.map((m) => [{ text: m.title.slice(0, 40), callback_data: `dm:${m.id}` }]),
    },
  })
}

/** [배차메모 고르기] 버튼 → 그 메모 글을 복사하기 쉽게 보낸다 */
export async function sendMemoBody(chatId: number, memoId: string) {
  const supabase = createAdminClient()
  const { data: memo } = await supabase.from("memos").select("title, body").eq("id", memoId).single()
  if (!memo) return
  await callTelegram(
    "sendMessage",
    copyMessage(chatId, `📤 기사에게 (배차메모: ${memo.title})`, memo.body || memo.title)
  )
}
