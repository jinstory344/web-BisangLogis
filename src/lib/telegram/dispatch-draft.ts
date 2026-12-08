import "server-only"

import { DROPOFF_TYPE_LABELS } from "@/lib/constants/dropoff-type"
import { getTodayInSeoul } from "@/lib/date"
import { createAdminClient } from "@/lib/supabase/admin"
import type { DropoffType } from "@/lib/supabase/database.types"
import { callTelegram } from "@/lib/telegram/bot"
import {
  clientOrigins,
  feeFor,
  guessClientByRoute,
  hospitalMode,
  joinHospitals,
  originDestinations,
  rankClients,
  routeKey,
  type HistoryRow,
  type RouteOption,
} from "@/lib/telegram/dispatch-suggest"
import { ROUTE_SPLIT, type DriverText } from "@/lib/telegram/driver-text"
import { findVehicle, type ParsedDispatch } from "@/lib/telegram/parse-dispatch"
import { MAX_AMOUNT, parseAmountToken, squash } from "@/lib/telegram/parse-sale"
import { saveDispatch } from "@/lib/telegram/save-dispatch"

/**
 * 버튼 배차: 기사 문자를 붙여넣으면 거래처 → 상차지 → 하차지(우영은 병원 골라 담기) → 날짜를 버튼으로 골라 등록한다.
 * 경로는 기사가 보낸 글자 그대로가 아니라 내가 쓰던 경로(지난 배차 기록)에서 고른다 — 배차 목록에서 같은 경로로 묶이게.
 * 고르는 중인 내용은 telegram_dispatch_drafts에 두고, 버튼에는 "d?:초안번호:번호"만 담는다(64바이트 제한).
 *
 * 운임: 기사 문자의 금액 = 기사 운임. 저장하는 운임(freight_amount) = 거래처 청구 운임 = 기사 운임 + 수수료.
 * 수수료는 같은 거래처·같은 경로의 지난 수수료(조은푸드처럼 수수료 있는 거래처만).
 *
 * 빠르게: 버튼을 누르면 먼저 텔레그램에 응답(버튼의 빙글빙글을 멈춤)하고,
 * 배차 기록은 필요한 단계에서 그 거래처 것만 읽는다.
 */

type Step = "client" | "origin" | "dest" | "hospital" | "await_route" | "await_dest" | "await_amount" | "date"

type DraftData = {
  step: Step
  driverName: string | null
  plateNo: string
  phone: string | null
  vehicleId: string | null
  driverAmount: number | null
  origin: string | null
  destination: string | null
  /** 기사 문자에 있던 경로(참고로 보여 주고, [기사 문자대로]로 쓸 수 있다) */
  driverOrigin: string | null
  driverDestination: string | null
  /** 하차지 버튼에서 고른 지난 청구 운임(기사 운임이 없을 때 씀) */
  routeFreight: number | null
  freight: number | null
  fee: number
  date: string | null
  dropoff: DropoffType
  cargoNote: string | null
  weightTon: number | null
  memo: string | null
  clientId: string | null
  clientName: string | null
  /** 경로로 거래처를 알아냈음 */
  guessed: boolean
  clientIds: string[]
  clientNames: string[]
  origins: string[]
  routes: RouteOption[]
  hospitalOrigin: string | null
  hospitals: string[]
  picked: number[]
  /** 날짜 선택(달력처럼 여러 날) 화면 */
  pickDate?: boolean
  messageId: number | null
}

type Admin = ReturnType<typeof createAdminClient>

const AWAIT_MINUTES = 30
/** 날짜 버튼: dt:초안:(오늘부터 며칠 + DATE_BASE), 문자 날짜는 DATE_TYPED */
const DATE_BASE = 50
const DATE_TYPED = 9
const DATE_PAST = 7
const DATE_FUTURE = 14

/** 배차 기록(최근 것 먼저). 거래처를 알면 그 거래처 것만 — 버튼마다 빠르게 */
async function loadHistory(supabase: Admin, clientId: string | null): Promise<HistoryRow[]> {
  const days = clientId ? 365 : 180
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
  let query = supabase
    .from("dispatches")
    .select("client_id, dispatch_date, origin, destination, freight_amount, fee_amount")
    .is("deleted_at", null)
    .gte("dispatch_date", since)
  if (clientId) query = query.eq("client_id", clientId)
  const { data, error } = await query
    .order("dispatch_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(clientId ? 1000 : 3000)
  if (error) throw new Error("배차 기록을 못 읽었습니다")
  return data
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

// ───────── 화면(메시지 + 버튼) ─────────

type Button = { text: string; callback_data: string }

function rows(buttons: Button[], perRow: number): Button[][] {
  const out: Button[][] = []
  for (let i = 0; i < buttons.length; i += perRow) out.push(buttons.slice(i, i + perRow))
  return out
}

function header(d: DraftData): string[] {
  const driver = [d.driverName, d.plateNo, d.phone].filter(Boolean).join(" · ")
  const lines = [`🚚 ${driver}`]
  if (d.driverOrigin && d.driverDestination && d.step !== "date") {
    lines.push(`(기사 문자: ${d.driverOrigin} → ${d.driverDestination})`)
  }
  if (d.clientId) lines.push(`거래처: ${d.clientName ?? "?"}${d.guessed ? " (경로로 찾음)" : ""}`)
  if (d.origin && d.destination) lines.push(`경로: ${d.origin} → ${d.destination}`)
  else if (d.origin) lines.push(`상차지: ${d.origin}`)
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

function render(id: number, d: DraftData): { text: string; keyboard: Button[][] } {
  const head = header(d)
  const stop: Button = { text: "그만두기", callback_data: `dx:${id}` }
  const changeClient: Button = {
    text: "거래처 바꾸기",
    callback_data: `dcc:${id}`,
  }
  const asDriver: Button[] =
    d.driverOrigin && d.driverDestination ? [{ text: "기사 문자대로", callback_data: `dk:${id}` }] : []

  switch (d.step) {
    case "client":
      return {
        text: [...head, "", "거래처를 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.clientIds.map((_, i) => ({
              text: d.clientNames[i] ?? "?",
              callback_data: `dc:${id}:${i}`,
            })),
            2
          ),
          [{ text: "다른 거래처 ▸", callback_data: `dca:${id}` }],
          [stop],
        ],
      }
    case "origin":
      return {
        text: [...head, "", "상차지를 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.origins.map((origin, i) => ({
              text: origin,
              callback_data: `dp:${id}:${i}`,
            })),
            2
          ),
          [{ text: "✏️ 직접 입력", callback_data: `dri:${id}` }, ...asDriver],
          [changeClient, stop],
        ],
      }
    case "dest":
      return {
        text: [...head, "", "하차지를 골라 주세요. (오른쪽 금액은 지난번 청구 운임)"].join("\n"),
        keyboard: [
          ...d.routes.map((r, i) => [
            {
              text: `${r.destination}${r.freight !== null ? `  ${won(r.freight)}` : ""}`,
              callback_data: `dr:${id}:${i}`,
            },
          ]),
          [{ text: "✏️ 하차지 직접 입력", callback_data: `ddi:${id}` }],
          [...(d.origins.length > 1 ? [{ text: "◂ 상차지 다시", callback_data: `dbo:${id}` }] : []), changeClient],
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
          picked.length > 0
            ? `하차지: ${joinHospitals(picked)}`
            : "병원을 가는 순서대로 눌러 주세요. (다시 누르면 빠져요)",
        ].join("\n"),
        keyboard: [
          ...rows(
            d.hospitals.map((name, i) => {
              const order = d.picked.indexOf(i)
              return {
                text: order >= 0 ? `${order + 1}. ${name}` : name,
                callback_data: `dh:${id}:${i}`,
              }
            }),
            3
          ),
          ...(picked.length > 0
            ? [
                [
                  {
                    text: `✅ 완료 (${picked.length}곳)`,
                    callback_data: `dhd:${id}`,
                  },
                ],
              ]
            : []),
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
    case "await_dest":
      return {
        text: [...head, "", "✏️ 하차지를 보내 주세요."].join("\n"),
        keyboard: [[changeClient, stop]],
      }
    case "await_amount":
      return {
        text: [...head, "", "💰 기사 운임을 보내 주세요. 예: 26만"].join("\n"),
        keyboard: [[{ text: "운임 없이 진행", callback_data: `dna:${id}` }, stop]],
      }
    case "date": {
      const today = getTodayInSeoul()
      const other: DropoffType = d.dropoff === "SAME_DAY" ? "NEXT_DAY" : "SAME_DAY"
      const dayButton = (offset: number, label?: string): Button => {
        const date = shiftDay(today, offset)
        return {
          text: label ? `${label} ${dayLabel(date)}` : dayLabel(date),
          callback_data: `dt:${id}:${offset + DATE_BASE}`,
        }
      }
      if (d.pickDate) {
        // 날짜 선택: 일주일 전 ~ 2주 뒤
        const offsets = Array.from({ length: DATE_PAST + DATE_FUTURE + 1 }, (_, i) => i - DATE_PAST)
        return {
          text: [...head, "", "날짜를 누르면 등록돼요."].join("\n"),
          keyboard: [
            ...rows(
              offsets.map((n) => dayButton(n, n === 0 ? "오늘" : undefined)),
              3
            ),
            [{ text: "◂ 뒤로", callback_data: `dd:${id}` }, stop],
          ],
        }
      }
      const typed =
        d.date && ![-1, 0, 1].some((n) => shiftDay(today, n) === d.date)
          ? [
              [
                {
                  text: `📅 문자 날짜 ${dayLabel(d.date)}`,
                  callback_data: `dt:${id}:${DATE_TYPED}`,
                },
              ],
            ]
          : []
      return {
        text: [...head, "", `날짜를 누르면 등록돼요. (하차: ${DROPOFF_TYPE_LABELS[d.dropoff]})`].join("\n"),
        keyboard: [
          ...typed,
          [dayButton(-1, "어제"), dayButton(0, "오늘"), dayButton(1, "내일")],
          [
            { text: "📅 날짜 선택", callback_data: `dd:${id}` },
            {
              text: `${DROPOFF_TYPE_LABELS[other]}으로`,
              callback_data: `do:${id}`,
            },
          ],
          [{ text: "경로 바꾸기", callback_data: `dbr:${id}` }, changeClient],
          [stop],
        ],
      }
    }
  }
}

async function show(chatId: number, id: number, d: DraftData): Promise<number | null> {
  const { text, keyboard } = render(id, d)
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
  const res = await callTelegram("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: markup,
  })
  const json = (await res.json().catch(() => null)) as {
    result?: { message_id?: number }
  } | null
  return json?.result?.message_id ?? null
}

// ───────── 단계 진행 ─────────

/** 경로를 처음부터 다시 고르게 */
function resetRoute(d: DraftData) {
  d.origin = null
  d.destination = null
  d.routeFreight = null
  d.freight = null
  d.fee = 0
}

/**
 * 거래처가 정해진 뒤: 상차지 고르기(우영처럼 병원이면 병원 골라 담기).
 * 기사 문자 경로가 지난 기록과 똑같아 거래처를 알아낸 경우만 바로 운임·날짜로.
 */
function afterClient(d: DraftData, history: HistoryRow[]) {
  if (!d.clientId) {
    d.step = "client"
    return
  }
  if (d.guessed && d.origin && d.destination) {
    afterRoute(d, history)
    return
  }
  resetRoute(d)
  const hospital = hospitalMode(history, d.clientId)
  if (hospital) {
    d.step = "hospital"
    d.hospitalOrigin = hospital.origin
    d.hospitals = hospital.hospitals
    d.picked = []
    return
  }
  d.origins = clientOrigins(history, d.clientId)
  if (d.origins.length === 0) {
    d.step = "await_route"
    return
  }
  if (d.origins.length === 1) {
    pickOrigin(d, history, d.origins[0])
    return
  }
  d.step = "origin"
}

function pickOrigin(d: DraftData, history: HistoryRow[], origin: string) {
  d.origin = origin
  d.destination = null
  d.routes = d.clientId ? originDestinations(history, d.clientId, origin) : []
  d.step = d.routes.length > 0 ? "dest" : "await_dest"
}

/** 경로가 정해진 뒤: 수수료 자동, 운임 = 기사 운임 + 수수료 (없으면 지난번 청구 운임) */
function afterRoute(d: DraftData, history: HistoryRow[]) {
  if (!d.clientId || !d.origin || !d.destination) return
  d.fee = feeFor(history, d.clientId, d.origin, d.destination)
  if (d.driverAmount !== null) d.freight = d.driverAmount + d.fee
  else if (d.routeFreight !== null) d.freight = d.routeFreight
  else d.freight = null
  d.pickDate = false
  d.step = d.freight === null ? "await_amount" : "date"
}

function toParsed(d: DraftData, date: string): ParsedDispatch {
  return {
    dispatch_date: date,
    client_id: d.clientId as string,
    client_name: d.clientName ?? "",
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
async function finish(supabase: Admin, chatId: number, d: DraftData, date: string) {
  const parsed = toParsed(d, date)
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
    await callTelegram("sendMessage", {
      chat_id: chatId,
      text: "⚠️ 금액이 너무 커요.",
    })
    return
  }

  // 버튼 메시지는 먼저 "등록 중"으로 바꿔 버튼을 없애고(다시 누르지 않게), 저장과 같이 진행한다
  const summary = header({ ...d, date, step: "date" })
  const edit = (status: string) =>
    d.messageId !== null
      ? callTelegram("editMessageText", {
          chat_id: chatId,
          message_id: d.messageId,
          text: [...summary, "", status].join("\n"),
        })
      : null
  const [, savedId] = await Promise.all([edit("⏳ 등록 중…"), saveDispatch(chatId, parsed)])
  await edit(savedId ? "✅ 등록했어요 (아래)" : "⚠️ 등록하지 못했어요 (아래 안내)")
}

async function saveDraft(supabase: Admin, id: number, d: DraftData) {
  await supabase
    .from("telegram_dispatch_drafts")
    .update({
      data: d as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
}

// ───────── 시작 · 버튼 · 글 ─────────

export async function startDispatchDraft(chatId: number, driver: DriverText) {
  const supabase = createAdminClient()
  const [history, clientsRes, vehiclesRes] = await Promise.all([
    loadHistory(supabase, null),
    supabase.from("clients").select("id, name").is("deleted_at", null),
    supabase.from("vehicles").select("id, plate_no, driver_name, driver_phone").is("deleted_at", null),
  ])
  const clients = clientsRes.data ?? []
  const nameOf = (id: string | null) => clients.find((c) => c.id === id)?.name ?? null
  const known = findVehicle(vehiclesRes.data ?? [], driver.plateNo)
  const clientIds = rankClients(history)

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
    clientName: null,
    guessed: false,
    clientIds,
    clientNames: clientIds.map((id) => nameOf(id) ?? "?"),
    origins: [],
    routes: [],
    hospitalOrigin: null,
    hospitals: [],
    picked: [],
    messageId: null,
  }
  // 기사 문자 경로가 지난 배차 경로와 똑같고 그 거래처가 한 곳뿐이면 그 거래처·그 경로로
  if (d.origin && d.destination) {
    const guess = guessClientByRoute(history, d.origin, d.destination)
    if (guess) {
      d.clientId = guess
      d.clientName = nameOf(guess)
      d.guessed = true
      // 띄어쓰기 등이 달라도 내가 쓰던 표기로
      const k = routeKey(d.origin, d.destination)
      const same = history.find((r) => r.client_id === guess && routeKey(r.origin, r.destination) === k)
      if (same) {
        d.origin = same.origin
        d.destination = same.destination
      }
    }
  }
  afterClient(d, history)

  const [, insert] = await Promise.all([
    // 오래된 초안 정리(이틀)
    supabase
      .from("telegram_dispatch_drafts")
      .delete()
      .lt("updated_at", new Date(Date.now() - 2 * 86_400_000).toISOString()),
    supabase
      .from("telegram_dispatch_drafts")
      .insert({
        chat_id: chatId,
        data: d as unknown as Record<string, unknown>,
      })
      .select("id")
      .single(),
  ])
  const { data: row, error } = insert
  if (error || !row) throw new Error(`버튼 배차를 시작하지 못했습니다: ${error?.message}`)

  d.messageId = await show(chatId, row.id, d)
  await saveDraft(supabase, row.id, d)
}

type Query = {
  id: string
  data?: string
  message?: { chat: { id: number }; message_id: number }
}

export async function handleDraftCallback(chatId: number, query: Query) {
  const answer = (text?: string) =>
    callTelegram("answerCallbackQuery", {
      callback_query_id: query.id,
      ...(text ? { text } : {}),
    })
  const match = (query.data ?? "").match(
    /^(dc|dca|dp|dr|dri|ddi|dbo|dbr|dk|dh|dhd|dt|dd|do|dcc|dna|dx):(\d+)(?::(\d+))?$/
  )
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
  d.origins ??= []
  if (query.message) d.messageId = query.message.message_id

  if (action === "dt") {
    if (d.step !== "date") return answer()
    const today = getTodayInSeoul()
    const offset = arg - DATE_BASE
    const date =
      arg === DATE_TYPED ? d.date : offset >= -DATE_PAST && offset <= DATE_FUTURE ? shiftDay(today, offset) : null
    if (!date) return answer()
    // 두 번 눌러도 한 건만: 초안을 먼저 지우고, 지운 쪽만 저장한다
    const { data: claimed } = await supabase.from("telegram_dispatch_drafts").delete().eq("id", id).select("id")
    if (!claimed || claimed.length === 0) return answer("이미 등록 중이에요")
    await Promise.all([answer("등록 중…"), finish(supabase, chatId, d, date)])
    return
  }
  if (action === "dhd" && d.picked.length === 0) return answer("병원을 골라 주세요")

  // 버튼의 빙글빙글은 바로 멈추고, 화면은 이어서 고친다
  const answered = answer()

  if (action === "dx") {
    await Promise.all([
      answered,
      supabase.from("telegram_dispatch_drafts").delete().eq("id", id),
      d.messageId !== null
        ? callTelegram("editMessageText", {
            chat_id: chatId,
            message_id: d.messageId,
            text: "그만뒀어요. 등록하지 않았어요.",
          })
        : null,
    ])
    return
  }

  // 배차 기록은 필요한 단계에서만, 그 거래처 것만
  let historyCache: HistoryRow[] | null = null
  const history = async () => (historyCache ??= await loadHistory(supabase, d.clientId))

  switch (action) {
    case "dc": {
      const clientId = d.clientIds[arg]
      if (!clientId) break
      d.clientId = clientId
      d.clientName = d.clientNames[arg] ?? null
      d.guessed = false
      afterClient(d, await history())
      break
    }
    case "dca": {
      // 전체 거래처(이름 순) — 기록이 적거나 없는 거래처도 고를 수 있게
      const { data: clients } = await supabase.from("clients").select("id, name").is("deleted_at", null)
      const sorted = [...(clients ?? [])].sort((a, b) => a.name.localeCompare(b.name, "ko")).slice(0, 60)
      d.clientIds = sorted.map((c) => c.id)
      d.clientNames = sorted.map((c) => c.name)
      d.step = "client"
      break
    }
    case "dcc":
      d.clientId = null
      d.clientName = null
      d.guessed = false
      d.origin = d.driverOrigin
      d.destination = d.driverDestination
      d.routeFreight = null
      d.freight = null
      d.fee = 0
      d.step = "client"
      break
    case "dbr":
      // 경로 다시 고르기(경로로 찾은 거래처여도 상차지부터)
      d.guessed = false
      afterClient(d, await history())
      break
    case "dp": {
      const origin = d.origins[arg]
      if (!origin) break
      pickOrigin(d, await history(), origin)
      break
    }
    case "dbo":
      resetRoute(d)
      d.step = "origin"
      break
    case "dr": {
      const route = d.routes[arg]
      if (!route) break
      d.origin = route.origin
      d.destination = route.destination
      d.routeFreight = route.freight
      afterRoute(d, await history())
      break
    }
    case "dk":
      if (!d.driverOrigin || !d.driverDestination) break
      d.origin = d.driverOrigin
      d.destination = d.driverDestination
      d.routeFreight = null
      afterRoute(d, await history())
      break
    case "dri":
      resetRoute(d)
      d.step = "await_route"
      break
    case "ddi":
      d.destination = null
      d.step = "await_dest"
      break
    case "dh": {
      if (arg < 0 || arg >= d.hospitals.length) break
      d.picked = d.picked.includes(arg) ? d.picked.filter((i) => i !== arg) : [...d.picked, arg]
      break
    }
    case "dhd": {
      d.origin = d.hospitalOrigin
      d.destination = joinHospitals(d.picked.map((i) => d.hospitals[i]))
      d.routeFreight = null
      afterRoute(d, await history())
      break
    }
    case "dna":
      // 운임이 비면 수수료만 남지 않게
      d.fee = 0
      d.step = "date"
      break
    case "dd":
      d.pickDate = !d.pickDate
      break
    case "do":
      d.dropoff = d.dropoff === "SAME_DAY" ? "NEXT_DAY" : "SAME_DAY"
      break
  }
  await Promise.all([answered, show(chatId, id, d), saveDraft(supabase, id, d)])
}

/** "평택-이천" 또는 두 줄 → [상차지, 하차지] */
function parseRouteText(lines: string[]): [string, string] | null {
  if (lines.length >= 2) return [lines[0], lines[1]]
  const parts = (lines[0] ?? "")
    .split(ROUTE_SPLIT)
    .map((p) => p.trim())
    .filter(Boolean)
  return parts.length === 2 ? [parts[0], parts[1]] : null
}

/**
 * 버튼 배차가 경로·하차지·운임 글을 기다리는 중이면 그 글로 이어 간다(30분 안). 처리했으면 true.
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
  if (!row || (waiting !== "await_route" && waiting !== "await_dest" && waiting !== "await_amount")) return false
  const d = row.data as unknown as DraftData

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
  } else if (d.step === "await_dest") {
    d.destination = lines.join(" ")
    d.routeFreight = null
    afterRoute(d, await loadHistory(supabase, d.clientId))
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
    afterRoute(d, await loadHistory(supabase, d.clientId))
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
  d.messageId = await show(chatId, row.id, d)
  await saveDraft(supabase, row.id, d)
  return true
}
