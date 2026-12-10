import { softDeleteExpense } from "@/lib/expense-installment-db"
import { revalidatePath } from "next/cache"
import { after, NextResponse } from "next/server"

import { getTodayInSeoul } from "@/lib/date"
import { sortCardNames } from "@/lib/constants/expense-cards"
import { softDelete } from "@/lib/soft-delete/soft-delete"
import { createAdminClient } from "@/lib/supabase/admin"
import { allowedChatIds, callTelegram, safeEqual, webhookSecret } from "@/lib/telegram/bot"
import { handleDraftCallback, handleDraftText, receiveDriverText } from "@/lib/telegram/dispatch-draft"
import { looksLikeBizInfo } from "@/lib/biz-info-paste"
import { handleBizCallback, startBizInfo } from "@/lib/telegram/biz-info"
import { handleBizPhotoCallback, startBizPhoto } from "@/lib/telegram/biz-photo"
import { handleExpenseCallback, handleExpenseText, startExpenseDraft } from "@/lib/telegram/expense-draft"
import { handleSaleCallback, handleSaleText, isMyPlate, startSaleDraft } from "@/lib/telegram/sale-draft"
import { hasPlate, parseDriverText } from "@/lib/telegram/driver-text"
import { parseDispatchLines } from "@/lib/telegram/parse-dispatch"
import { saveDispatch, sendMemoBody } from "@/lib/telegram/save-dispatch"
import { saveExpense } from "@/lib/telegram/save-expense"
import { loadMyVehicle, saveSale } from "@/lib/telegram/save-sale"
import { shortcutGuide, smsForwardToken } from "@/lib/telegram/sms-forward"
import { handleTaxCallback } from "@/lib/telegram/tax-invoice"
import { parseExpenseLines } from "@/lib/telegram/parse-expense"
import { detectKind, normalizeLeadingDate, parseSaleLines } from "@/lib/telegram/parse-sale"

export const dynamic = "force-dynamic"

const HELP = [
  "첫 줄에 종류(매출·지출·배차, 줄여서 매·지·배 또는 ㅁㅊ·ㅈㅊ·ㅂㅊ), 다음 줄부터 한 줄에 하나씩 써 주세요.",
  "",
  "🚚 기사 문자를 그대로 붙여넣으면 버튼 배차:",
  "이름 · 차량번호 · 연락처 (경로·운임은 있으면 같이)",
  "→ 거래처 → 상차지 → 하차지(병원은 골라 담기) → 운임(숫자만: 26 = 26만) → 상차일·하차(당착·익착·날짜) → [등록]",
  "· 기사 운임에 수수료 있는 거래처는 지난 수수료를 더해 청구 운임으로",
  "· 등록되면 거래처에 보낼 글과 기사에게 보낼 글(배차메모)이 바로 와요",
  "· 📱 '단축어'라고 보내면 기사 문자를 자동으로 넘기는 아이폰 설정을 알려 줘요",
  "",
  "💰 버튼 매출: 'ㅁ' 한 글자 → 거래처나 출처(지인·카톡·24시) → 상차지 → 하차지 → 금액(공급가, 숫자만) → 지불·날짜 → [등록]",
  "· 내 정보(이름·차량번호·연락처)를 붙여넣으면 외부 오더 매출로 시작해요",
  "· 등록되면 거래처·오더자에게 보낼 글(내 차량 정보)이 바로 와요",
  "",
  "🧾 사업자 정보 글을 붙여넣으면(사진은 글자를 길게 눌러 복사) 청구처 사업자 정보로 저장 + 청구처 빈 매출에 연결",
  "📷 글자 복사가 안 되는 사진은 그대로 보내면 → 청구처를 골라 사진을 붙여 둬요(계산서 화면에서 보며 입력)",
  "",
  "💸 버튼 지출: 'ㅈ' 한 글자 → 항목 → 세부 항목 → 금액(숫자만, 주유는 8,50 = 8만·50리터) → 결제(카드·일시불/할부)·날짜 → [등록]",
  "",
  "🎤 말로 한 줄에 넣어도 돼요 (키보드 마이크):",
  "매출 평택에서 이천까지 15만 원 현금",
  "지출 주유 8만 원 카드 50리터",
  "배차 아토무역 이재근 평택에서 이천까지 33만 원 수수료 2만 원 냉동 3 김진승",
  "· 상차지는 '~에서', 하차지는 '~까지'를 붙여 말하면 가장 정확해요",
  "",
  "매출 예:",
  "매출",
  "75만",
  "피셔",
  "칠곡경북대,부산대",
  "지인,마상구",
  "세금 주주부린물류",
  "",
  "· 출처는 '지인,마상구'·'카톡,스마일,오더자'·'스마일,오더자'처럼 쉼표로, 거래처는 이름 앞글자(우영)만",
  "· 사업자 정보는 '세금 상호' (세금계산서로 들어가요)",
  "· 금액·날짜(11/14, 어제, 첫 줄이면 1114도)·지불방법(이체·현금)·출처·사업자 정보는 아무 줄에나",
  "· 나머지 줄은 차례로 상차지 → 하차지",
  "· 날짜를 안 쓰면 오늘, 지불방법을 안 쓰면 세금계산서",
  "",
  "지출 예:",
  "지출",
  "8만",
  "주유",
  "(결제방법 카드·이체·현금·토스·카카오, 안 쓰면 카드 / 나머지 줄은 비고)",
  "",
  "배차 예:",
  "배차",
  "부산2곳",
  "현대그린",
  "익착",
  "33만",
  "아토무역 이재근 010-1234-5678",
  "서울86바7754 김진승 010-9876-5432",
  "냉동3",
  "1.6",
  "(하차일 안 쓰면 당착 / 수수료는 수2만 / 냉동3 = 물량 냉동 3파레트 / 1.6 = 1.6톤",
  " 거래처 줄 = 거래처 담당자 연락처, 차량 줄 = 차량번호 차주 연락처(차량 줄은 순서 상관없음), 연락처는 빼도 돼요.",
  " 등록된 차량이면 차주 연락처는 자동)",
].join("\n")

type TelegramUpdate = {
  message?: {
    chat: { id: number }
    text?: string
    caption?: string
    photo?: { file_id: string; width: number; height: number }[]
    document?: { file_id: string; mime_type?: string }
  }
  callback_query?: {
    id: string
    data?: string
    message?: { chat: { id: number }; message_id: number; text?: string }
  }
}

function sendText(chatId: number, text: string, extra: Record<string, unknown> = {}) {
  return callTelegram("sendMessage", { chat_id: chatId, text, ...extra })
}

type CancelTable = "sales" | "expenses" | "dispatches"

function refreshApp(table: CancelTable) {
  revalidatePath("/")
  revalidatePath(`/${table}`)
}

async function askAgain(chatId: number, error: string) {
  await sendText(chatId, `❓ ${error}\n\n등록하지 않았어요. 고쳐서 다시 보내 주세요.`)
}

async function handleSale(chatId: number, lines: string[]) {
  const supabase = createAdminClient()
  const [sourcesRes, clientsRes] = await Promise.all([
    supabase.from("sale_sources").select("major, sub").is("deleted_at", null),
    supabase.from("clients").select("id, name").is("deleted_at", null),
  ])
  if (sourcesRes.error || clientsRes.error) throw new Error("출처·거래처 목록을 못 읽었습니다")

  const parsed = parseSaleLines(lines, {
    today: getTodayInSeoul(),
    sources: sourcesRes.data,
    clients: clientsRes.data,
  })
  if (!parsed.ok) return askAgain(chatId, parsed.error)
  await saveSale(chatId, parsed.value)
}

async function handleExpense(chatId: number, lines: string[]) {
  const supabase = createAdminClient()
  const { data: categories, error: catError } = await supabase
    .from("expense_categories")
    .select("major, minor")
    .is("deleted_at", null)
    .not("minor", "is", null)
  if (catError) throw new Error("지출 분류 목록을 못 읽었습니다")
  // 카드 목록은 못 읽어도 카드 이름 없이 등록은 된다
  const { data: cards } = await supabase
    .from("expense_cards")
    .select("name, sort_order, created_at")
    .is("deleted_at", null)

  const parsed = parseExpenseLines(lines, {
    today: getTodayInSeoul(),
    categories: categories.map((c) => ({ major: c.major, minor: c.minor as string })),
    cards: sortCardNames(cards ?? []),
  })
  if (!parsed.ok) return askAgain(chatId, parsed.error)
  await saveExpense(chatId, parsed.value)
}

async function handleDispatch(chatId: number, lines: string[]) {
  const supabase = createAdminClient()
  const [clientsRes, vehiclesRes, recentRes] = await Promise.all([
    supabase.from("clients").select("id, name").is("deleted_at", null),
    supabase.from("vehicles").select("id, plate_no, driver_name, driver_phone").is("deleted_at", null),
    // "조은푸드"만 쓰면 묶음 중 가장 최근에 배차한 곳으로
    supabase
      .from("dispatches")
      .select("client_id")
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(300),
  ])
  if (clientsRes.error || vehiclesRes.error) throw new Error("거래처·차량 목록을 못 읽었습니다")

  const parsed = parseDispatchLines(lines, {
    today: getTodayInSeoul(),
    clients: clientsRes.data,
    vehicles: vehiclesRes.data,
    recentClientIds: (recentRes.data ?? []).map((r) => r.client_id).filter((id): id is string => !!id),
  })
  if (!parsed.ok) {
    // ㅂㅊ 입력은 그대로 다시 묻는다(금액 뜻이 달라서 버튼 배차로 넘기지 않음). 기사 문자만이면 안내
    const tip =
      parsed.error.startsWith("거래처를 못 찾았어요") && hasPlate(lines.join("\n"))
        ? "\n\n💡 거래처를 버튼으로 고르려면 'ㅂㅊ' 없이 기사 문자만 붙여넣어 주세요."
        : ""
    return askAgain(chatId, parsed.error + tip)
  }
  await saveDispatch(chatId, parsed.value)
}

/**
 * 배차를 취소할 때, 그 배차와 함께 봇이 차량 정보에 추가했던 차량이면(배차 직전 1분 안에 생겼고
 * 다른 배차에 쓰이지 않음) 같이 뺀다. 잘못 쓴 번호가 차량 목록에 남지 않게.
 */
async function removeVehicleAddedWith(dispatchId: string): Promise<boolean> {
  const supabase = createAdminClient()
  const { data: dispatch } = await supabase
    .from("dispatches")
    .select("vehicle_id, created_at")
    .eq("id", dispatchId)
    .single()
  if (!dispatch?.vehicle_id) return false

  const [{ data: vehicle }, { count }] = await Promise.all([
    supabase.from("vehicles").select("created_at").eq("id", dispatch.vehicle_id).is("deleted_at", null).single(),
    supabase
      .from("dispatches")
      .select("id", { count: "exact", head: true })
      .eq("vehicle_id", dispatch.vehicle_id)
      .is("deleted_at", null),
  ])
  if (!vehicle || (count ?? 0) > 0) return false
  const gap = new Date(dispatch.created_at).getTime() - new Date(vehicle.created_at).getTime()
  if (gap < 0 || gap > 60_000) return false

  await softDelete(supabase, "vehicles", dispatch.vehicle_id)
  revalidatePath("/vehicles")
  return true
}

async function handleCancel(query: NonNullable<TelegramUpdate["callback_query"]>) {
  const match = query.data?.match(/^cancel:(sales|expenses|dispatches):([0-9a-f-]{36})$/)
  const message = query.message
  if (!match || !message) {
    await callTelegram("answerCallbackQuery", { callback_query_id: query.id })
    return
  }
  try {
    const table = match[1] as CancelTable
    const supabase = createAdminClient()
    // 지출이 할부면 회차 전체를 함께 취소한다
    if (table === "expenses") await softDeleteExpense(supabase, match[2])
    else await softDelete(supabase, table, match[2])
    const removedVehicle = table === "dispatches" ? await removeVehicleAddedWith(match[2]) : false
    refreshApp(table)
    await callTelegram("editMessageText", {
      chat_id: message.chat.id,
      message_id: message.message_id,
      text: `❌ 취소했어요${removedVehicle ? " · 함께 추가했던 차량도 뺐어요" : ""} (앱 휴지통에서 되살릴 수 있어요)\n\n${message.text ?? ""}`,
    })
    await callTelegram("answerCallbackQuery", { callback_query_id: query.id, text: "취소했어요" })
  } catch (error) {
    console.error("telegram cancel failed", error)
    await callTelegram("answerCallbackQuery", {
      callback_query_id: query.id,
      text: "취소하지 못했어요. 앱에서 지워 주세요.",
      show_alert: true,
    })
  }
}

/**
 * 깨우기: /api/ping이 2분마다 부른다. 이 함수(봇)를 깨워 두고 텔레그램 연결도 열어 둬서 버튼이 빨리 반응하게.
 * 아무 데이터도 돌려주지 않는다.
 */
export async function GET() {
  if (process.env.TELEGRAM_BOT_TOKEN) await callTelegram("getMe", {}).catch(() => null)
  return NextResponse.json(
    { ok: true, region: process.env.VERCEL_REGION ?? null },
    { headers: { "Cache-Control": "no-store" } }
  )
}

/** 텔레그램 봇 웹훅: 허락된 대화방의 메시지로 매출·지출·배차를 등록하고 [취소] 버튼을 처리한다. */
export async function POST(request: Request) {
  const token = process.env.TELEGRAM_BOT_TOKEN
  const given = request.headers.get("x-telegram-bot-api-secret-token") ?? ""
  if (!token || !safeEqual(given, webhookSecret(token))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  const update = (await request.json()) as TelegramUpdate
  const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id
  if (chatId === undefined) return NextResponse.json({ ok: true })

  // 텔레그램은 200을 못 받으면 같은 메시지를 다시 보내므로(중복 등록) 오류가 나도 200으로 끝낸다.
  try {
    if (!allowedChatIds().includes(String(chatId))) {
      await sendText(
        chatId,
        `이 대화방은 아직 등록되지 않았어요.\n대화방 번호: ${chatId}\n\n이 번호를 Vercel 환경 변수 TELEGRAM_CHAT_ID에 넣어 주세요.`
      )
      return NextResponse.json({ ok: true })
    }

    if (update.callback_query) {
      const query = update.callback_query
      const data = query.data ?? ""
      if (data.startsWith("dm:")) {
        await sendMemoBody(chatId, data.slice(3))
        await callTelegram("answerCallbackQuery", { callback_query_id: query.id })
      } else if (data.startsWith("tax:")) {
        await handleTaxCallback(query)
      } else if (data.startsWith("d") || data.startsWith("s") || data.startsWith("e") || data.startsWith("b")) {
        // 버튼 배차: 버튼의 빙글빙글은 받자마자 멈추고, 화면 고치기는 웹훅 응답에 실어 보낸다(텔레그램 왕복 한 번 절약)
        // 텔레그램에 답(answerCallbackQuery)과 저장 같은 오래 걸리는 일은 응답을 보낸 뒤(after) 뒤에서 한다.
        const started = Date.now()
        const answered = callTelegram("answerCallbackQuery", { callback_query_id: query.id }).catch(() => null)
        const { reply, later } = data.startsWith("s")
          ? await handleSaleCallback(chatId, query)
          : data.startsWith("e")
            ? await handleExpenseCallback(chatId, query)
            : data.startsWith("bp:")
              ? await handleBizPhotoCallback(chatId, query)
              : data.startsWith("b")
                ? await handleBizCallback(chatId, query)
                : await handleDraftCallback(chatId, query)
        const replied = Date.now() - started
        after(async () => {
          await answered
          if (later) {
            await later().catch(async (error) => {
              console.error("telegram dispatch save failed", error)
              await sendText(chatId, "⚠️ 등록 중 오류가 났어요. 등록됐는지 앱에서 확인해 주세요.").catch(() => {})
            })
          }
          console.log(
            `telegram button ${data.split(":")[0]} reply ${replied}ms total ${Date.now() - started}ms region ${process.env.VERCEL_REGION ?? "-"}`
          )
        })
        if (reply) return NextResponse.json(reply)
      } else {
        await handleCancel(query)
      }
      return NextResponse.json({ ok: true })
    }

    // 사업자등록증 사진(글자 복사가 안 될 때) → 어느 청구처인지 골라 사진을 붙여 둔다
    const photos = update.message?.photo
    const doc = update.message?.document
    if ((photos && photos.length > 0) || doc?.mime_type?.startsWith("image/")) {
      const largest = photos && photos.length > 0 ? photos[photos.length - 1] : null
      await startBizPhoto(chatId, {
        fileId: largest ? largest.file_id : doc!.file_id,
        contentType: largest ? "image/jpeg" : doc!.mime_type!,
        caption: update.message?.caption ?? null,
      })
      return NextResponse.json({ ok: true })
    }

    let lines = (update.message?.text ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
    // "단축어" → 아이폰 단축어로 기사 문자를 자동으로 넘기는 설정 안내(주소·열쇠)
    if (lines.length === 1 && lines[0].replace(/\s/g, "") === "단축어" && token) {
      await sendText(chatId, shortcutGuide(smsForwardToken(token)))
      return NextResponse.json({ ok: true })
    }
    let kind = lines.length > 0 ? detectKind(lines[0]) : null
    // 말로 한 줄에 다 넣은 메시지("매출 평택에서 이천까지 15만 원"): 첫 단어가 종류
    if (kind === null && lines.length === 1) {
      const spoken = lines[0].match(/^(\S+?)[,.]?\s+(.+)$/)
      const spokenKind = spoken ? detectKind(spoken[1]) : null
      if (spoken && spokenKind) {
        kind = spokenKind
        lines = [spoken[1], spoken[2]]
      }
    }
    // 종류 바로 아래 "1123"·"11 23"은 날짜(11/23)로
    const body = normalizeLeadingDate(lines.slice(1))
    if (lines.length === 1 && ["ㅁ", "매", "매출", "ㅁㅊ"].includes(lines[0].replace(/\s/g, ""))) {
      // 'ㅁ' 한 글자 → 버튼 매출(거래처·출처 고르기부터)
      await startSaleDraft(chatId, null)
    } else if (lines.length === 1 && ["ㅈ", "지", "지출", "ㅈㅊ"].includes(lines[0].replace(/\s/g, ""))) {
      // 'ㅈ' 한 글자 → 버튼 지출(항목 고르기부터)
      await startExpenseDraft(chatId)
    } else if (kind === "sale") {
      await handleSale(chatId, body)
    } else if (kind === "expense") {
      await handleExpense(chatId, body)
    } else if (kind === "dispatch") {
      await handleDispatch(chatId, body)
    } else if (
      kind === null &&
      lines.length >= 2 &&
      !hasPlate(lines.join("\n")) &&
      looksLikeBizInfo(lines.join("\n"))
    ) {
      // 사업자 정보 글(오더 준 분이 보낸 것, 또는 아이폰 사진에서 복사한 글) → 청구처 사업자 정보로 저장
      await startBizInfo(chatId, looksLikeBizInfo(lines.join("\n")) as NonNullable<ReturnType<typeof looksLikeBizInfo>>)
    } else if (kind === null && hasPlate(lines.join("\n"))) {
      // 기사가 보낸 문자(이름·차량번호·연락처·경로·운임)를 그대로 붙여넣음 → 버튼으로 거래처·경로·날짜
      // 내 차량번호(메모 "내 차량정보")면 외부 오더 매출로
      const driver = parseDriverText(lines, getTodayInSeoul())
      if (!driver) await sendText(chatId, HELP)
      else if (isMyPlate(driver.plateNo, (await loadMyVehicle())?.plateNo ?? null)) await startSaleDraft(chatId, driver)
      else await receiveDriverText(chatId, driver, "paste")
    } else if (
      kind === null &&
      ((await handleExpenseText(chatId, lines)) ||
        (await handleSaleText(chatId, lines)) ||
        (await handleDraftText(chatId, lines)))
    ) {
      // 버튼 배차가 경로·운임을 기다리던 중
    } else {
      await sendText(chatId, HELP)
    }
  } catch (error) {
    console.error("telegram webhook failed", error)
    await sendText(chatId, "⚠️ 처리 중 오류가 났어요. 등록됐는지 앱에서 확인해 주세요.").catch(() => {})
  }
  return NextResponse.json({ ok: true })
}
