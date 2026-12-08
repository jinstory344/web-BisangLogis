import "server-only"

import { DROPOFF_TYPE_LABELS } from "@/lib/constants/dropoff-type"
import { getTodayInSeoul } from "@/lib/date"
import { createAdminClient } from "@/lib/supabase/admin"
import type { DropoffType } from "@/lib/supabase/database.types"
import { callTelegram } from "@/lib/telegram/bot"
import {
  clientRoutes,
  feeFor,
  guessClientByRoute,
  hospitalMode,
  joinHospitals,
  rankClients,
  type HistoryRow,
  type RouteOption,
} from "@/lib/telegram/dispatch-suggest"
import { ROUTE_SPLIT, type DriverText } from "@/lib/telegram/driver-text"
import { findVehicle, type ParsedDispatch } from "@/lib/telegram/parse-dispatch"
import { MAX_AMOUNT, parseAmountToken, squash } from "@/lib/telegram/parse-sale"
import { saveDispatch } from "@/lib/telegram/save-dispatch"

/**
 * 버튼 배차: 기사 문자를 붙여넣으면 거래처 → 경로(병원 골라 담기) → 날짜를 버튼으로 골라 등록한다.
 * 고르는 중인 내용은 telegram_dispatch_drafts에 두고, 버튼에는 "d?:초안번호:번호"만 담는다(64바이트 제한).
 *
 * 운임: 기사 문자의 금액 = 기사 운임. 저장하는 운임(freight_amount) = 거래처 청구 운임 = 기사 운임 + 수수료.
 * 수수료는 같은 거래처·같은 경로의 지난 수수료(조은푸드처럼 수수료 있는 거래처만).
 */

type Step = "client" | "route" | "hospital" | "await_route" | "await_amount" | "date"

type DraftData = {
  step: Step
  driverName: string | null
  plateNo: string
  phone: string | null
  vehicleId: string | null
  driverAmount: number | null
  origin: string | null
  destination: string | null
  /** 기사 문자에 있던 경로(거래처를 바꿔도 남긴다) */
  driverOrigin: string | null
  driverDestination: string | null
  /** 경로 버튼에서 고른 지난 청구 운임(기사 운임이 없을 때 씀) */
  routeFreight: number | null
  freight: number | null
  fee: number
  date: string | null
  dropoff: DropoffType
  cargoNote: string | null
  weightTon: number | null
  memo: string | null
  clientId: string | null
  /** 경로로 거래처를 알아냈음 */
  guessed: boolean
  clientIds: string[]
  routes: RouteOption[]
  hospitalOrigin: string | null
  hospitals: string[]
  picked: number[]
  messageId: number | null
}

type Admin = ReturnType<typeof createAdminClient>
type Ctx = { clients: { id: string; name: string }[]; history: HistoryRow[] }

const AWAIT_MINUTES = 30

async function loadCtx(supabase: Admin): Promise<Ctx> {
  const since = new Date(Date.now() - 180 * 86_400_000).toISOString().slice(0, 10)
  const [clientsRes, historyRes] = await Promise.all([
    supabase.from("clients").select("id, name").is("deleted_at", null),
    supabase
      .from("dispatches")
      .select("client_id, dispatch_date, origin, destination, freight_amount, fee_amount")
      .is("deleted_at", null)
      .gte("dispatch_date", since)
      .order("dispatch_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(3000),
  ])
  if (clientsRes.error || historyRes.error) throw new Error("거래처·배차 기록을 못 읽었습니다")
  return { clients: clientsRes.data, history: historyRes.data }
}

const won = (n: number) => {
  if (n % 10_000 === 0) return `${n / 10_000}만`
  if (n % 1_000 === 0 && n >= 10_000) return `${(n / 10_000).toFixed(1).replace(/\.0$/, "")}만`
  return `${n.toLocaleString("ko-KR")}원`
}
const WEEK = ["일", "월", "화", "수", "목", "금", "토"]

function shiftDay(today: string, days: number): string {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function dayLabel(date: string): string {
  const weekday = WEEK[new Date(`${date}T00:00:00Z`).getUTCDay()]
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}(${weekday})`
}

function clientName(ctx: Ctx, id: string | null): string {
  return ctx.clients.find((c) => c.id === id)?.name ?? "?"
}

// ───────── 화면(메시지 + 버튼) ─────────

type Button = { text: string; callback_data: string }

function rows(buttons: Button[], perRow: number): Button[][] {
  const out: Button[][] = []
  for (let i = 0; i < buttons.length; i += perRow) out.push(buttons.slice(i, i + perRow))
  return out
}

function header(d: DraftData, ctx: Ctx): string[] {
  const driver = [d.driverName, d.plateNo, d.phone].filter(Boolean).join(" · ")
  const lines = [`🚚 ${driver}`]
  if (d.clientId) lines.push(`거래처: ${clientName(ctx, d.clientId)}${d.guessed ? " (경로로 찾음)" : ""}`)
  if (d.origin && d.destination) lines.push(`경로: ${d.origin} → ${d.destination}`)
  if (d.freight !== null) {
    lines.push(
      d.fee
        ? `운임: ${won(d.freight)} (기사 ${won(d.freight - d.fee)} + 수수료 ${won(d.fee)})`
        : `운임: ${won(d.freight)}`
    )
  } else if (d.driverAmount !== null) {
    lines.push(`기사 운임: ${won(d.driverAmount)}`)
  }
  if (d.date) lines.push(`날짜: ${dayLabel(d.date)} · ${DROPOFF_TYPE_LABELS[d.dropoff]}`)
  return lines
}

function render(id: number, d: DraftData, ctx: Ctx): { text: string; keyboard: Button[][] } {
  const head = header(d, ctx)
  const stop: Button = { text: "그만두기", callback_data: `dx:${id}` }
  const changeClient: Button = { text: "거래처 바꾸기", callback_data: `dcc:${id}` }

  switch (d.step) {
    case "client":
      return {
        text: [...head, "", "거래처를 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.clientIds.map((cid, i) => ({ text: clientName(ctx, cid), callback_data: `dc:${id}:${i}` })),
            2
          ),
          ...(d.clientIds.length < ctx.clients.length
            ? [[{ text: "다른 거래처 ▸", callback_data: `dca:${id}` }]]
            : []),
          [stop],
        ],
      }
    case "route":
      return {
        text: [...head, "", "경로를 골라 주세요. (오른쪽 금액은 지난번 청구 운임)"].join("\n"),
        keyboard: [
          ...d.routes.map((r, i) => [
            {
              text: `${r.origin} → ${r.destination}${r.freight !== null ? `  ${won(r.freight)}` : ""}`,
              callback_data: `dr:${id}:${i}`,
            },
          ]),
          [{ text: "✏️ 직접 입력", callback_data: `dri:${id}` }, changeClient],
          [stop],
        ],
      }
    case "hospital": {
      const picked = d.picked.map((i) => d.hospitals[i])
      return {
        text: [
          ...head,
          "",
          `상차지: ${d.hospitalOrigin}`,
          picked.length > 0 ? `하차지: ${joinHospitals(picked)}` : "병원을 가는 순서대로 눌러 주세요. (다시 누르면 빠져요)",
        ].join("\n"),
        keyboard: [
          ...rows(
            d.hospitals.map((name, i) => {
              const order = d.picked.indexOf(i)
              return { text: order >= 0 ? `${order + 1}. ${name}` : name, callback_data: `dh:${id}:${i}` }
            }),
            3
          ),
          ...(picked.length > 0 ? [[{ text: `✅ 완료 (${picked.length}곳)`, callback_data: `dhd:${id}` }]] : []),
          [{ text: "✏️ 직접 입력", callback_data: `dri:${id}` }, changeClient],
          [stop],
        ],
      }
    }
    case "await_route":
      return {
        text: [...head, "", "✏️ 경로를 보내 주세요. 예: 평택-이천 (또는 두 줄로 상차지/하차지)"].join("\n"),
        keyboard: [[changeClient, stop]],
      }
    case "await_amount":
      return {
        text: [...head, "", "💰 기사 운임을 보내 주세요. 예: 26만"].join("\n"),
        keyboard: [[{ text: "운임 없이 진행", callback_data: `dna:${id}` }, stop]],
      }
    case "date": {
      const today = getTodayInSeoul()
      const days = [0, 1, 2].map((n) => shiftDay(today, n))
      const names = ["오늘", "내일", "모레"]
      const other: DropoffType = d.dropoff === "SAME_DAY" ? "NEXT_DAY" : "SAME_DAY"
      const typed = d.date && !days.includes(d.date)
        ? [[{ text: `📅 문자 날짜 ${dayLabel(d.date)}`, callback_data: `dt:${id}:9` }]]
        : []
      return {
        text: [...head, "", `날짜를 누르면 등록돼요. (하차: ${DROPOFF_TYPE_LABELS[d.dropoff]})`].join("\n"),
        keyboard: [
          ...typed,
          days.map((date, i) => ({ text: `${names[i]} ${dayLabel(date)}`, callback_data: `dt:${id}:${i}` })),
          [{ text: `어제 ${dayLabel(shiftDay(today, -1))}`, callback_data: `dt:${id}:3` }],
          [{ text: `${DROPOFF_TYPE_LABELS[other]}으로 바꾸기`, callback_data: `do:${id}` }, changeClient],
          [stop],
        ],
      }
    }
  }
}

async function show(chatId: number, id: number, d: DraftData, ctx: Ctx): Promise<number | null> {
  const { text, keyboard } = render(id, d, ctx)
  const markup = { inline_keyboard: keyboard }
  if (d.messageId !== null) {
    const res = await callTelegram("editMessageText", {
      chat_id: chatId,
      message_id: d.messageId,
      text,
      reply_markup: markup,
    })
    if (res.ok) return d.messageId
    // 같은 내용으로 고치려 하면 400 "message is not modified" — 그건 괜찮다. 그 밖의 실패면 새로 보낸다
    const body = await res.text().catch(() => "")
    if (body.includes("not modified")) return d.messageId
  }
  const res = await callTelegram("sendMessage", { chat_id: chatId, text, reply_markup: markup })
  const json = (await res.json().catch(() => null)) as { result?: { message_id?: number } } | null
  return json?.result?.message_id ?? null
}

// ───────── 단계 진행 ─────────

/** 거래처가 정해진 뒤: 경로가 있으면 운임으로, 없으면 경로(또는 병원) 고르기 */
function afterClient(d: DraftData, ctx: Ctx) {
  if (!d.clientId) {
    d.step = "client"
    return
  }
  if (d.origin && d.destination) {
    afterRoute(d, ctx)
    return
  }
  const hospital = hospitalMode(ctx.history, d.clientId)
  if (hospital) {
    d.step = "hospital"
    d.hospitalOrigin = hospital.origin
    d.hospitals = hospital.hospitals
    d.picked = []
    return
  }
  d.routes = clientRoutes(ctx.history, d.clientId)
  d.step = d.routes.length > 0 ? "route" : "await_route"
}

/** 경로가 정해진 뒤: 수수료 자동, 운임 = 기사 운임 + 수수료 (없으면 지난번 청구 운임) */
function afterRoute(d: DraftData, ctx: Ctx) {
  if (!d.clientId || !d.origin || !d.destination) return
  d.fee = feeFor(ctx.history, d.clientId, d.origin, d.destination)
  if (d.driverAmount !== null) d.freight = d.driverAmount + d.fee
  else if (d.routeFreight !== null) d.freight = d.routeFreight
  d.step = d.freight === null ? "await_amount" : "date"
}

function toParsed(d: DraftData, ctx: Ctx, date: string): ParsedDispatch {
  return {
    dispatch_date: date,
    client_id: d.clientId as string,
    client_name: clientName(ctx, d.clientId),
    contact_name: null,
    contact_phone: null,
    origin: d.origin as string,
    destination: d.destination as string,
    dropoff_type: d.dropoff,
    pallet_count: null,
    weight_ton: d.weightTon,
    cargo_box_type: null,
    cargo_note: d.cargoNote,
    vehicle_id: d.vehicleId,
    plate_no_snapshot: d.plateNo,
    driver_name_snapshot: d.driverName,
    driver_phone_snapshot: d.phone,
    freight_amount: d.freight,
    fee_amount: d.fee,
    memo: d.memo,
  }
}

/** 초안은 부른 쪽에서 이미 지웠다(두 번 눌림 방지) */
async function finish(supabase: Admin, chatId: number, d: DraftData, ctx: Ctx, date: string) {
  const parsed = toParsed(d, ctx, date)
  // 담당자는 그 거래처 지난 배차의 담당자로 (건마다 다르면 앱에서 고친다)
  const { data: last } = await supabase
    .from("dispatches")
    .select("contact_name, contact_phone")
    .eq("client_id", parsed.client_id)
    .is("deleted_at", null)
    .not("contact_name", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
  parsed.contact_name = last?.[0]?.contact_name ?? null
  parsed.contact_phone = last?.[0]?.contact_phone ?? null
  if (parsed.freight_amount !== null && parsed.freight_amount > MAX_AMOUNT) {
    await callTelegram("sendMessage", { chat_id: chatId, text: "⚠️ 금액이 너무 커요." })
    return
  }

  const savedId = await saveDispatch(chatId, parsed)
  if (!savedId) return
  if (d.messageId !== null) {
    await callTelegram("editMessageText", {
      chat_id: chatId,
      message_id: d.messageId,
      text: [...header({ ...d, date }, ctx), "", "✅ 등록했어요 (아래)"].join("\n"),
    })
  }
}

async function saveDraft(supabase: Admin, id: number, d: DraftData) {
  await supabase
    .from("telegram_dispatch_drafts")
    .update({ data: d as unknown as Record<string, unknown>, updated_at: new Date().toISOString() })
    .eq("id", id)
}

// ───────── 시작 · 버튼 · 글 ─────────

export async function startDispatchDraft(chatId: number, driver: DriverText) {
  const supabase = createAdminClient()
  const [ctx, vehiclesRes] = await Promise.all([
    loadCtx(supabase),
    supabase.from("vehicles").select("id, plate_no, driver_name, driver_phone").is("deleted_at", null),
  ])
  const known = findVehicle(vehiclesRes.data ?? [], driver.plateNo)

  const d: DraftData = {
    step: "client",
    driverName: driver.driverName ?? known?.driver_name ?? null,
    plateNo: known?.plate_no ?? driver.plateNo,
    phone: driver.phone ?? known?.driver_phone ?? null,
    vehicleId: known?.id ?? null,
    driverAmount: driver.driverAmount,
    origin: driver.origin,
    destination: driver.destination,
    driverOrigin: driver.origin,
    driverDestination: driver.destination,
    routeFreight: null,
    freight: null,
    fee: 0,
    date: driver.date,
    dropoff: driver.dropoff ?? "SAME_DAY",
    cargoNote: driver.cargoNote,
    weightTon: driver.weightTon,
    memo: driver.rest.length > 0 ? driver.rest.join(" / ") : null,
    clientId: null,
    guessed: false,
    clientIds: rankClients(ctx.history),
    routes: [],
    hospitalOrigin: null,
    hospitals: [],
    picked: [],
    messageId: null,
  }
  // 기사 문자에 경로가 있고, 그 경로로 배차한 거래처가 한 곳뿐이면 그 거래처로
  if (d.origin && d.destination) {
    const guess = guessClientByRoute(ctx.history, d.origin, d.destination)
    if (guess) {
      d.clientId = guess
      d.guessed = true
    }
  }
  afterClient(d, ctx)

  // 오래된 초안 정리(이틀)
  await supabase
    .from("telegram_dispatch_drafts")
    .delete()
    .lt("updated_at", new Date(Date.now() - 2 * 86_400_000).toISOString())

  const { data: row, error } = await supabase
    .from("telegram_dispatch_drafts")
    .insert({ chat_id: chatId, data: d as unknown as Record<string, unknown> })
    .select("id")
    .single()
  if (error || !row) throw new Error(`버튼 배차를 시작하지 못했습니다: ${error?.message}`)

  d.messageId = await show(chatId, row.id, d, ctx)
  await saveDraft(supabase, row.id, d)
}

type Query = {
  id: string
  data?: string
  message?: { chat: { id: number }; message_id: number }
}

export async function handleDraftCallback(chatId: number, query: Query) {
  const answer = (text?: string) =>
    callTelegram("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text } : {}) })
  const match = (query.data ?? "").match(/^(dc|dca|dr|dri|dh|dhd|dt|do|dcc|dna|dx):(\d+)(?::(\d+))?$/)
  if (!match) return answer()
  const [, action, idText, argText] = match
  const id = Number(idText)
  const arg = argText === undefined ? -1 : Number(argText)

  const supabase = createAdminClient()
  const { data: row } = await supabase
    .from("telegram_dispatch_drafts")
    .select("data")
    .eq("id", id)
    .eq("chat_id", chatId)
    .maybeSingle()
  if (!row) return answer("이미 끝났거나 지난 배차예요. 기사 문자를 다시 붙여넣어 주세요.")
  const d = row.data as unknown as DraftData
  if (query.message) d.messageId = query.message.message_id

  if (action === "dx") {
    await supabase.from("telegram_dispatch_drafts").delete().eq("id", id)
    if (d.messageId !== null) {
      await callTelegram("editMessageText", {
        chat_id: chatId,
        message_id: d.messageId,
        text: "그만뒀어요. 등록하지 않았어요.",
      })
    }
    return answer()
  }

  const ctx = await loadCtx(supabase)
  switch (action) {
    case "dc": {
      const clientId = d.clientIds[arg]
      if (!clientId) return answer()
      d.clientId = clientId
      d.guessed = false
      afterClient(d, ctx)
      break
    }
    case "dca":
      // 전체 거래처(이름 순) — 기록이 적거나 없는 거래처도 고를 수 있게
      d.clientIds = [...ctx.clients]
        .sort((a, b) => a.name.localeCompare(b.name, "ko"))
        .slice(0, 60)
        .map((c) => c.id)
      d.step = "client"
      break
    case "dcc":
      d.clientId = null
      d.guessed = false
      d.origin = d.driverOrigin
      d.destination = d.driverDestination
      d.routeFreight = null
      d.freight = null
      d.fee = 0
      d.step = "client"
      if (d.clientIds.length === 0) d.clientIds = rankClients(ctx.history)
      break
    case "dr": {
      const route = d.routes[arg]
      if (!route) return answer()
      d.origin = route.origin
      d.destination = route.destination
      d.routeFreight = route.freight
      afterRoute(d, ctx)
      break
    }
    case "dri":
      d.step = "await_route"
      break
    case "dh": {
      if (arg < 0 || arg >= d.hospitals.length) return answer()
      d.picked = d.picked.includes(arg) ? d.picked.filter((i) => i !== arg) : [...d.picked, arg]
      break
    }
    case "dhd": {
      if (d.picked.length === 0) return answer("병원을 골라 주세요")
      d.origin = d.hospitalOrigin
      d.destination = joinHospitals(d.picked.map((i) => d.hospitals[i]))
      d.routeFreight = null
      afterRoute(d, ctx)
      break
    }
    case "dna":
      // 운임이 비면 수수료만 남지 않게
      d.fee = 0
      d.step = "date"
      break
    case "do":
      d.dropoff = d.dropoff === "SAME_DAY" ? "NEXT_DAY" : "SAME_DAY"
      break
    case "dt": {
      if (d.step !== "date") return answer()
      const today = getTodayInSeoul()
      const date =
        arg === 9 ? d.date : arg === 3 ? shiftDay(today, -1) : arg >= 0 && arg <= 2 ? shiftDay(today, arg) : null
      if (!date) return answer()
      // 두 번 눌러도 한 건만: 초안을 먼저 지우고, 지운 쪽만 저장한다
      const { data: claimed } = await supabase
        .from("telegram_dispatch_drafts")
        .delete()
        .eq("id", id)
        .select("id")
      if (!claimed || claimed.length === 0) return answer("이미 등록 중이에요")
      await answer("등록 중…")
      return finish(supabase, chatId, d, ctx, date)
    }
  }
  await show(chatId, id, d, ctx)
  await saveDraft(supabase, id, d)
  return answer()
}

/** "평택-이천" 또는 두 줄 → [상차지, 하차지] */
function parseRouteText(lines: string[]): [string, string] | null {
  if (lines.length >= 2) return [lines[0], lines[1]]
  const parts = (lines[0] ?? "").split(ROUTE_SPLIT).map((p) => p.trim()).filter(Boolean)
  return parts.length === 2 ? [parts[0], parts[1]] : null
}

/**
 * 버튼 배차가 경로·운임 글을 기다리는 중이면 그 글로 이어 간다(30분 안). 처리했으면 true.
 */
export async function handleDraftText(chatId: number, lines: string[]): Promise<boolean> {
  if (lines.length === 0) return false
  const supabase = createAdminClient()
  const { data: rowsFound } = await supabase
    .from("telegram_dispatch_drafts")
    .select("id, data, updated_at")
    .eq("chat_id", chatId)
    .gte("updated_at", new Date(Date.now() - AWAIT_MINUTES * 60_000).toISOString())
    .order("updated_at", { ascending: false })
    .limit(1)
  // 가장 최근 초안이 글을 기다리는 중일 때만 (예전 초안이 가져가지 않게)
  const row = rowsFound?.[0]
  const waiting = row ? (row.data as unknown as DraftData).step : null
  if (!row || (waiting !== "await_route" && waiting !== "await_amount")) return false
  const d = row.data as unknown as DraftData
  const ctx = await loadCtx(supabase)

  if (d.step === "await_amount") {
    const amount = parseAmountToken(squash(lines[0]).replace(/^(?:기사)?운임/, ""))
    if (amount === null) {
      await callTelegram("sendMessage", {
        chat_id: chatId,
        text: "❓ 운임을 못 읽었어요. 예: 26만 (없으면 위의 [운임 없이 진행])",
      })
      return true
    }
    d.driverAmount = amount
    d.freight = amount + d.fee
    d.step = "date"
  } else {
    const route = parseRouteText(lines)
    if (!route) {
      await callTelegram("sendMessage", {
        chat_id: chatId,
        text: "❓ 경로를 못 읽었어요. 예: 평택-이천 (또는 두 줄로 상차지/하차지)",
      })
      return true
    }
    ;[d.origin, d.destination] = route
    d.routeFreight = null
    afterRoute(d, ctx)
  }
  // 글을 보낸 뒤라 버튼 메시지는 새로 아래에 띄운다
  if (d.messageId !== null) {
    await callTelegram("editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: d.messageId,
      reply_markup: { inline_keyboard: [] },
    })
  }
  d.messageId = null
  d.messageId = await show(chatId, row.id, d, ctx)
  await saveDraft(supabase, row.id, d)
  return true
}
