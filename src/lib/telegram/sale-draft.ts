import "server-only"

import { PAYMENT_METHOD_LABELS } from "@/lib/constants/payment-method"
import { getTodayInSeoul } from "@/lib/date"
import { createAdminClient } from "@/lib/supabase/admin"
import type { PaymentMethod } from "@/lib/supabase/database.types"
import { callTelegram, SELECTED } from "@/lib/telegram/bot"
import {
  dayLabel,
  NONE,
  parseRouteText,
  rows,
  shiftDay,
  won,
  type Button,
  type CallbackResult,
  type WebhookReply,
} from "@/lib/telegram/dispatch-draft"
import {
  clientOrigins,
  contactPlan,
  hospitalMode,
  joinHospitals,
  originDestinations,
  parseContactText,
  parseTypedAmount,
  rankContacts,
  routeDriverAmounts,
  type ContactOption,
  type ContactPlan,
  type RouteOption,
} from "@/lib/telegram/dispatch-suggest"
import type { DriverText } from "@/lib/telegram/driver-text"
import { MAX_AMOUNT, type ParsedSale } from "@/lib/telegram/parse-sale"
import {
  asHistory,
  CLIENT_SOURCE,
  lastBilling,
  lastPayment,
  rankOrderers,
  rankSaleStarts,
  sourceKey,
  sourceLabel,
  type Orderer,
  type SaleHistoryRow,
  type SaleSource,
} from "@/lib/telegram/sale-suggest"
import { loadMyVehicle, saveSale, type MyVehicle } from "@/lib/telegram/save-sale"

/**
 * 매출 버튼 등록 — 배차 버튼과 같은 흐름.
 *
 * 시작: "ㅁ"(또는 매·매출) 한 글자 → 거래처·외부 출처 버튼,
 *       사장님 정보(메모 "내 차량정보"의 차량번호)를 붙여넣으면 → 외부 오더(출처) 먼저.
 * 거래처 매출: 거래처 → 상차지 → 하차지 → 금액 → (담당자) → 지불·날짜 → [등록] → 거래처에게 보낼 글
 * 외부 오더:  출처 → 오더자 → 상차지 → 하차지 → 금액 → 지불·날짜·청구처 → [등록] → 오더자에게 보낼 글
 *
 * 금액은 공급가(세액은 세금계산서일 때 자동). 고르는 중인 내용은 telegram_dispatch_drafts(kind: "sale")에 둔다.
 * 버튼은 "s?:초안번호:번호".
 */

type Step =
  | "start"
  | "orderer"
  | "origin"
  | "dest"
  | "hospital"
  | "await_route"
  | "await_dest"
  | "amount"
  | "contact"
  | "await_billing"
  | "final"

type SaleDraft = {
  kind: "sale"
  step: Step
  /** 사장님 정보를 붙여넣어 시작함(외부 오더 먼저) */
  fromPaste: boolean
  /** 첫 화면에서 외부 오더 출처 목록을 보이는 중 */
  showSources?: boolean
  me: MyVehicle | null
  clientIds: string[]
  clientNames: string[]
  sources: SaleSource[]
  clientId: string | null
  clientName: string | null
  source: SaleSource | null
  orderers: Orderer[]
  orderer: string | null
  ordererPhone: string | null
  origins: string[]
  routes: RouteOption[]
  /** 우영로지스처럼 하차지가 병원이면: 병원 이름(많이 간 순)과 고른 순서 */
  hospitals: string[]
  picked: number[]
  origin: string | null
  destination: string | null
  pasteOrigin: string | null
  pasteDestination: string | null
  amounts: number[]
  supply: number | null
  contactMode: ContactPlan["mode"] | null
  contacts: ContactOption[]
  contactName: string | null
  contactPhone: string | null
  payment: PaymentMethod
  billing: string | null
  saleDate: string
  pickDate: boolean
  cargoNote: string | null
  weightTon: number | null
  messageId: number | null
}

type Admin = ReturnType<typeof createAdminClient>

const AWAIT_MINUTES = 30
const DATE_BASE = 50
const DATE_PAST = 7
const DATE_FUTURE = 14
const NOBODY = 99
const PAYMENTS: PaymentMethod[] = ["TAX_INVOICE", "TRANSFER", "CASH"]
const SALE_COLUMNS =
  "sale_date, client_id, source_major, source_sub, source_minor, origin, destination, supply_amount, payment_method, billing_entity_name, contact_name, order_contact_phone"

/** 매출 기록(최근 것 먼저). 거래처·출처를 알면 그것만 */
async function loadSales(supabase: Admin, d: Pick<SaleDraft, "clientId" | "source"> | null): Promise<SaleHistoryRow[]> {
  const since = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10)
  let query = supabase.from("sales").select(SALE_COLUMNS).is("deleted_at", null).gte("sale_date", since)
  if (d?.clientId) query = query.eq("client_id", d.clientId)
  else if (d?.source) {
    query = query.is("client_id", null).eq("source_major", d.source.major)
    query = d.source.sub ? query.eq("source_sub", d.source.sub) : query.is("source_sub", null)
  }
  const { data, error } = await query
    .order("sale_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(d ? 1000 : 3000)
  if (error) throw new Error("매출 기록을 못 읽었습니다")
  return data as SaleHistoryRow[]
}

function groupKey(d: SaleDraft): string {
  if (d.clientId) return `c:${d.clientId}`
  return d.source ? sourceKey(d.source) : ""
}

// ───────── 화면 ─────────

function header(d: SaleDraft): string[] {
  const lines = ["💰 매출 등록"]
  if (d.clientId) {
    lines.push(`거래처: ${d.clientName ?? "?"}${d.contactName ? ` · 담당 ${d.contactName}` : ""}`)
  } else if (d.source) {
    const who = d.orderer ? ` · ${d.orderer}${d.ordererPhone ? ` ${d.ordererPhone}` : ""}` : ""
    lines.push(`출처: ${sourceLabel(d.source)}${who}`)
  }
  if (d.origin && d.destination) lines.push(`경로: ${d.origin} → ${d.destination}`)
  else if (d.origin) lines.push(`상차지: ${d.origin}`)
  else if (d.pasteOrigin && d.pasteDestination) lines.push(`(붙여넣은 경로: ${d.pasteOrigin} → ${d.pasteDestination})`)
  if (d.supply !== null) lines.push(`금액: ${won(d.supply)} (공급가)`)
  return lines
}

function render(id: number, d: SaleDraft): { text: string; keyboard: Button[][] } {
  const head = header(d)
  const stop: Button = { text: "그만두기", callback_data: `sx:${id}` }
  const restart: Button = { text: "처음부터", callback_data: `sb:${id}` }
  const title = (text: string): Button[] => [{ text, callback_data: `sz:${id}` }]
  const check = (on: boolean, text: string) => `${on ? SELECTED : ""}${text}`

  switch (d.step) {
    case "start": {
      // 첫 화면은 거래처만(좁게), 맨 밑 [외부 오더]를 누르면 출처 목록. 내 정보를 붙여넣었으면 출처부터.
      if (d.showSources) {
        return {
          text: [...head, "", "📱 외부 오더 — 출처를 골라 주세요."].join("\n"),
          keyboard: [
            ...rows(
              d.sources.map((s, i) => ({ text: sourceLabel(s), callback_data: `ss:${id}:${i}` })),
              2
            ),
            [{ text: "◂ 거래처", callback_data: `ssc:${id}` }, stop],
          ],
        }
      }
      return {
        text: [...head, "", "거래처를 골라 주세요. (외부 오더는 맨 밑)"].join("\n"),
        keyboard: [
          ...rows(
            d.clientIds.map((_, i) => ({ text: d.clientNames[i] ?? "?", callback_data: `sc:${id}:${i}` })),
            2
          ),
          [{ text: "다른 거래처 ▸", callback_data: `sca:${id}` }],
          [{ text: "📱 외부 오더 ▸", callback_data: `sso:${id}` }],
          [stop],
        ],
      }
    }
    case "orderer":
      return {
        text: [...head, "", "오더자를 고르거나 이름을 보내 주세요. (번호까지: 홍길동 010-1234-5678)"].join("\n"),
        keyboard: [
          ...rows(
            d.orderers.map((o, i) => ({ text: o.name, callback_data: `so:${id}:${i}` })),
            3
          ),
          [{ text: "오더자 없이", callback_data: `so:${id}:${NOBODY}` }],
          [restart, stop],
        ],
      }
    case "origin":
      return {
        text: [...head, "", "상차지를 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.origins.map((o, i) => ({ text: o, callback_data: `sp:${id}:${i}` })),
            2
          ),
          [
            { text: "✏️ 직접 입력", callback_data: `sri:${id}` },
            ...(d.pasteOrigin && d.pasteDestination ? [{ text: "붙여넣은 경로대로", callback_data: `sk:${id}` }] : []),
          ],
          [restart, stop],
        ],
      }
    case "dest":
      return {
        text: [...head, "", "하차지를 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.routes.map((r, i) => ({ text: r.destination, callback_data: `sr:${id}:${i}` })),
            2
          ),
          [{ text: "✏️ 하차지 직접 입력", callback_data: `sdi:${id}` }],
          [...(d.origins.length > 1 ? [{ text: "◂ 상차지 다시", callback_data: `sbo:${id}` }] : []), restart],
          [stop],
        ],
      }
    case "hospital": {
      const picked = d.picked.map((i) => d.hospitals[i])
      return {
        text: [
          ...head,
          "",
          picked.length > 0
            ? `하차지: ${joinHospitals(picked)}`
            : "병원을 가는 순서대로 눌러 주세요. (다시 누르면 빠져요)",
        ].join("\n"),
        keyboard: [
          ...rows(
            d.hospitals.map((name, i) => {
              const order = d.picked.indexOf(i)
              return { text: order >= 0 ? `${order + 1}. ${name}` : name, callback_data: `sh:${id}:${i}` }
            }),
            3
          ),
          ...(picked.length > 0 ? [[{ text: `👉 다 골랐어요 (${picked.length}곳)`, callback_data: `shd:${id}` }]] : []),
          [
            { text: "✏️ 하차지 직접 입력", callback_data: `sdi:${id}` },
            { text: "◂ 상차지 다시", callback_data: `sbo:${id}` },
          ],
          [restart, stop],
        ],
      }
    }
    case "await_route":
      return {
        text: [...head, "", "✏️ 경로를 보내 주세요. 예: 평택-이천 (또는 두 줄로 상차지/하차지)"].join("\n"),
        keyboard: [[restart, stop]],
      }
    case "await_dest":
      return { text: [...head, "", "✏️ 하차지를 보내 주세요."].join("\n"), keyboard: [[restart, stop]] }
    case "amount":
      return {
        text: [...head, "", "💰 금액(공급가)을 고르거나 숫자만 보내 주세요. 예: 30 → 30만"].join("\n"),
        keyboard: [
          ...rows(
            d.amounts.map((a, i) => ({ text: won(a), callback_data: `sa:${id}:${i}` })),
            3
          ),
          [{ text: "경로 바꾸기", callback_data: `sch:${id}` }, stop],
        ],
      }
    case "contact":
      return {
        text: [...head, "", "담당자를 고르거나 이름을 보내 주세요. (번호까지: 홍길동 010-1234-5678)"].join("\n"),
        keyboard: [
          ...rows(
            d.contacts.map((c, i) => ({ text: c.name, callback_data: `sn:${id}:${i}` })),
            3
          ),
          [{ text: "담당자 없이", callback_data: `sn:${id}:${NOBODY}` }, stop],
        ],
      }
    case "await_billing":
      return {
        text: [...head, "", "🧾 계산서 받을 상호(청구처)를 보내 주세요."].join("\n"),
        keyboard: [[{ text: "청구처 없이", callback_data: `sbn:${id}` }, stop]],
      }
    case "final": {
      const today = getTodayInSeoul()
      const vat = d.payment === "TAX_INVOICE" && d.supply !== null ? Math.floor((d.supply + 5) / 10) : 0
      const needBilling = d.payment === "TAX_INVOICE" && !d.clientId
      const summary = [
        ...head,
        d.supply !== null && vat ? `합계: ${won(d.supply + vat)} (세액 ${vat.toLocaleString("ko-KR")}원)` : null,
        `💳 ${PAYMENT_METHOD_LABELS[d.payment]} · 📦 ${dayLabel(d.saleDate)}`,
        needBilling ? `🧾 청구처: ${d.billing ?? "(없음 — 계산서 화면에서 넣어도 돼요)"}` : null,
        "",
        "맞으면 [등록]을 눌러 주세요.",
      ].filter((line) => line !== null)
      if (d.pickDate) {
        const offsets = Array.from({ length: DATE_PAST + DATE_FUTURE + 1 }, (_, i) => i - DATE_PAST)
        return {
          text: summary.join("\n"),
          keyboard: [
            title("📦 날짜"),
            ...rows(
              offsets.map((n) => {
                const date = shiftDay(today, n)
                const label = n === 0 ? `오늘 ${dayLabel(date)}` : n === 1 ? `내일 ${dayLabel(date)}` : dayLabel(date)
                return { text: check(d.saleDate === date, label), callback_data: `st:${id}:${n + DATE_BASE}` }
              }),
              3
            ),
            [{ text: "◂ 뒤로", callback_data: `sd:${id}` }, stop],
          ],
        }
      }
      const yesterday = shiftDay(today, -1)
      const tomorrow = shiftDay(today, 1)
      const other = ![yesterday, today, tomorrow].includes(d.saleDate)
      return {
        text: summary.join("\n"),
        keyboard: [
          title("💳 지불"),
          PAYMENTS.map((p, i) => ({
            text: check(d.payment === p, PAYMENT_METHOD_LABELS[p]),
            callback_data: `sm:${id}:${i}`,
          })),
          title("📦 날짜"),
          [
            { text: check(d.saleDate === yesterday, "어제"), callback_data: `st:${id}:${DATE_BASE - 1}` },
            { text: check(d.saleDate === today, "오늘"), callback_data: `st:${id}:${DATE_BASE}` },
            { text: check(d.saleDate === tomorrow, "내일"), callback_data: `st:${id}:${DATE_BASE + 1}` },
            { text: other ? `${SELECTED}${dayLabel(d.saleDate)}` : "📅 선택", callback_data: `sd:${id}` },
          ],
          ...(needBilling ? [[{ text: "🧾 청구처 바꾸기", callback_data: `sbl:${id}` }]] : []),
          [{ text: "✅ 등록하기 ✅", callback_data: `sg:${id}` }],
          [
            { text: "경로 바꾸기", callback_data: `sch:${id}` },
            { text: "금액 바꾸기", callback_data: `sam:${id}` },
          ],
          [restart, stop],
        ],
      }
    }
  }
}

function editReply(chatId: number, id: number, d: SaleDraft): WebhookReply {
  const { text, keyboard } = render(id, d)
  return {
    method: "editMessageText",
    chat_id: chatId,
    message_id: d.messageId,
    text,
    reply_markup: { inline_keyboard: keyboard },
  }
}

async function sendNew(chatId: number, id: number, d: SaleDraft): Promise<number | null> {
  const { text, keyboard } = render(id, d)
  const res = await callTelegram("sendMessage", { chat_id: chatId, text, reply_markup: { inline_keyboard: keyboard } })
  const json = (await res.json().catch(() => null)) as { result?: { message_id?: number } } | null
  return json?.result?.message_id ?? null
}

async function saveDraft(supabase: Admin, id: number, d: SaleDraft) {
  await supabase
    .from("telegram_dispatch_drafts")
    .update({ data: d as unknown as Record<string, unknown>, updated_at: new Date().toISOString() })
    .eq("id", id)
}

// ───────── 단계 진행 ─────────

function resetRoute(d: SaleDraft) {
  d.origin = null
  d.destination = null
  d.supply = null
}

/** 거래처·오더자가 정해진 뒤: 붙여넣은 경로가 있으면 그대로, 아니면 상차지 고르기 */
function toRoute(d: SaleDraft, history: SaleHistoryRow[]) {
  const keepSupply = d.supply
  resetRoute(d)
  d.supply = keepSupply
  d.origins = clientOrigins(asHistory(history), groupKey(d))
  d.hospitals = hospitalMode(asHistory(history), groupKey(d))?.hospitals ?? []
  d.picked = []
  // 지난 상차지가 없으면 붙여넣은 경로를 그대로, 있으면 고르기(붙여넣은 경로는 [붙여넣은 경로대로] 버튼)
  if (d.origins.length === 0 && d.pasteOrigin && d.pasteDestination) {
    d.origin = d.pasteOrigin
    d.destination = d.pasteDestination
    afterRoute(d, history)
  } else if (d.origins.length === 0) d.step = "await_route"
  // 병원 거래처(우영)는 상차지가 하나여도 고르게
  else if (d.origins.length === 1 && d.hospitals.length === 0) pickOrigin(d, history, d.origins[0])
  else d.step = "origin"
}

function pickOrigin(d: SaleDraft, history: SaleHistoryRow[], origin: string) {
  d.origin = origin
  d.destination = null
  if (d.hospitals.length > 0) {
    d.picked = []
    d.step = "hospital"
    return
  }
  d.routes = originDestinations(asHistory(history), groupKey(d), origin)
  d.step = d.routes.length > 0 ? "dest" : "await_dest"
}

/** 경로 다음: 금액(붙여넣은 금액이 있으면 건너뜀) */
function afterRoute(d: SaleDraft, history: SaleHistoryRow[]) {
  if (!d.origin || !d.destination) return
  d.amounts = routeDriverAmounts(asHistory(history), groupKey(d), d.origin, d.destination, 6)
  if (d.supply !== null) afterAmount(d)
  else d.step = "amount"
}

function afterAmount(d: SaleDraft) {
  d.pickDate = false
  d.step = d.contactMode === "pick" && d.contactName === null ? "contact" : "final"
}

function toParsed(d: SaleDraft): ParsedSale {
  const isClient = d.clientId !== null
  return {
    sale_date: d.saleDate,
    origin: d.origin as string,
    destination: d.destination as string,
    supply_amount: d.supply as number,
    payment_method: d.payment,
    source_major: isClient ? CLIENT_SOURCE : (d.source?.major ?? null),
    source_sub: isClient ? null : (d.source?.sub ?? null),
    source_minor: isClient ? d.clientName : d.orderer,
    client_id: d.clientId,
    billing_entity_name: isClient ? null : d.billing,
    memo: null,
    cargo_note: d.cargoNote,
    weight_ton: d.weightTon,
    contact_name: isClient ? d.contactName || null : null,
    contact_phone: isClient ? d.contactPhone : d.ordererPhone,
  }
}

// ───────── 시작 ─────────

/**
 * 매출 버튼 등록 시작. pasted가 있으면 사장님 정보를 붙여넣은 것(외부 오더 먼저,
 * 붙여넣은 경로·금액·날짜는 그대로 쓴다).
 */
export async function startSaleDraft(chatId: number, pasted: DriverText | null) {
  const supabase = createAdminClient()
  const [history, clientsRes, me] = await Promise.all([
    loadSales(supabase, null),
    supabase.from("clients").select("id, name").is("deleted_at", null),
    pasted ? Promise.resolve(null) : loadMyVehicle(),
  ])
  const clients = clientsRes.data ?? []
  const { clientIds, sources } = rankSaleStarts(history)

  const d: SaleDraft = {
    kind: "sale",
    step: "start",
    fromPaste: pasted !== null,
    showSources: pasted !== null,
    me: pasted ? { plateNo: pasted.plateNo, driverName: pasted.driverName, phone: pasted.phone } : me,
    clientIds,
    clientNames: clientIds.map((id) => clients.find((c) => c.id === id)?.name ?? "?"),
    sources,
    clientId: null,
    clientName: null,
    source: null,
    orderers: [],
    orderer: null,
    ordererPhone: null,
    origins: [],
    routes: [],
    hospitals: [],
    picked: [],
    origin: null,
    destination: null,
    pasteOrigin: pasted?.origin ?? null,
    pasteDestination: pasted?.destination ?? null,
    amounts: [],
    supply: pasted?.driverAmount ?? null,
    contactMode: null,
    contacts: [],
    contactName: null,
    contactPhone: null,
    payment: "TAX_INVOICE",
    billing: null,
    saleDate: pasted?.date ?? getTodayInSeoul(),
    pickDate: false,
    cargoNote: pasted?.cargoNote ?? null,
    weightTon: pasted?.weightTon ?? null,
    messageId: null,
  }

  const { data: row, error } = await supabase
    .from("telegram_dispatch_drafts")
    .insert({ chat_id: chatId, data: d as unknown as Record<string, unknown> })
    .select("id")
    .single()
  if (error || !row) throw new Error(`매출 등록을 시작하지 못했습니다: ${error?.message}`)
  d.messageId = await sendNew(chatId, row.id, d)
  await saveDraft(supabase, row.id, d)
}

// ───────── 버튼 ─────────

type Query = { id: string; data?: string; message?: { chat: { id: number }; message_id: number } }

/** 매출 버튼 처리. 버튼 응답은 route.ts가 보낸다. 화면 고치기는 웹훅 응답으로 돌려준다 */
export async function handleSaleCallback(chatId: number, query: Query): Promise<CallbackResult> {
  const match = (query.data ?? "").match(
    /^(sc|sca|sso|ssc|ss|sb|so|sp|sri|sdi|sbo|sr|sh|shd|sk|sa|sn|sm|st|sd|sbl|sbn|sch|sam|sg|sx|sz):(\d+)(?::(\d+))?$/
  )
  if (!match) return NONE
  const [, action, idText, argText] = match
  const id = Number(idText)
  const arg = argText === undefined ? -1 : Number(argText)
  if (action === "sz") return NONE

  const supabase = createAdminClient()
  const { data: row } = await supabase
    .from("telegram_dispatch_drafts")
    .select("data")
    .eq("id", id)
    .eq("chat_id", chatId)
    .maybeSingle()
  if (!row || (row.data as { kind?: string }).kind !== "sale") {
    return {
      reply: query.message
        ? {
            method: "editMessageReplyMarkup",
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: { inline_keyboard: [] },
          }
        : null,
    }
  }
  const d = row.data as unknown as SaleDraft
  if (query.message) d.messageId = query.message.message_id
  d.hospitals ??= []
  d.picked ??= []

  if (action === "sx") {
    await supabase.from("telegram_dispatch_drafts").delete().eq("id", id)
    return {
      reply:
        d.messageId !== null
          ? {
              method: "editMessageText",
              chat_id: chatId,
              message_id: d.messageId,
              text: "그만뒀어요. 등록하지 않았어요.",
            }
          : null,
    }
  }

  if (action === "sg") {
    if (d.step !== "final" || !d.origin || !d.destination || d.supply === null) return NONE
    if (d.supply + Math.floor((d.supply + 5) / 10) > MAX_AMOUNT) return NONE
    // 두 번 눌러도 한 건만
    const { data: claimed } = await supabase.from("telegram_dispatch_drafts").delete().eq("id", id).select("id")
    if (!claimed || claimed.length === 0) return NONE
    const summary = header(d).concat(`💳 ${PAYMENT_METHOD_LABELS[d.payment]} · 📦 ${dayLabel(d.saleDate)}`)
    const edit = (status: string) =>
      d.messageId !== null
        ? callTelegram("editMessageText", {
            chat_id: chatId,
            message_id: d.messageId,
            text: [...summary, "", status].join("\n"),
          })
        : null
    const to = d.clientId
      ? ["📤 거래처에게", d.clientName, d.contactName, d.contactPhone].filter(Boolean).join(" · ")
      : ["📤 오더자에게", d.orderer, d.ordererPhone].filter(Boolean).join(" · ")
    return {
      reply:
        d.messageId !== null
          ? {
              method: "editMessageText",
              chat_id: chatId,
              message_id: d.messageId,
              text: [...summary, "", "⏳ 등록 중…"].join("\n"),
            }
          : null,
      later: async () => {
        const me = d.me ?? (await loadMyVehicle())
        const savedId = await saveSale(chatId, toParsed(d), { me, to })
        await edit(savedId ? "✅ 등록했어요 (아래)" : "⚠️ 등록하지 못했어요 (아래 안내)")
      },
    }
  }

  let historyCache: SaleHistoryRow[] | null = null
  const history = async () => (historyCache ??= await loadSales(supabase, d))

  switch (action) {
    case "sc": {
      const clientId = d.clientIds[arg]
      if (!clientId) return NONE
      d.clientId = clientId
      d.clientName = d.clientNames[arg] ?? null
      d.source = null
      const [past, registered] = await Promise.all([
        history(),
        supabase
          .from("client_contacts")
          .select("name, phone")
          .eq("client_id", clientId)
          .is("deleted_at", null)
          .order("sort_order"),
      ])
      // 담당자 규칙은 배차와 같다(대부분 없음 → 없음, 여러 명 → 고르기, 한 명 → 자동)
      const plan = contactPlan(asHistory(past), groupKey(d))
      d.contactMode = plan.mode
      d.contactName = plan.mode === "auto" ? plan.name : null
      d.contactPhone = plan.mode === "auto" ? plan.phone : null
      d.contacts = plan.mode === "pick" ? rankContacts(asHistory(past), groupKey(d), registered.data ?? []) : []
      d.payment = lastPayment(past, groupKey(d))
      toRoute(d, past)
      break
    }
    case "sca": {
      const { data: clients } = await supabase.from("clients").select("id, name").is("deleted_at", null)
      const sorted = [...(clients ?? [])].sort((a, b) => a.name.localeCompare(b.name, "ko")).slice(0, 60)
      d.clientIds = sorted.map((c) => c.id)
      d.clientNames = sorted.map((c) => c.name)
      d.step = "start"
      break
    }
    case "sso":
      d.showSources = true
      d.step = "start"
      break
    case "ssc":
      d.showSources = false
      d.step = "start"
      break
    case "ss": {
      const source = d.sources[arg]
      if (!source) return NONE
      d.source = source
      d.clientId = null
      d.clientName = null
      d.contactMode = null
      const past = await history()
      d.orderers = rankOrderers(past, source)
      d.payment = lastPayment(past, sourceKey(source))
      d.step = "orderer"
      break
    }
    case "sb":
      // 처음부터(거래처·출처 다시)
      d.clientId = null
      d.clientName = null
      d.source = null
      d.orderer = null
      d.ordererPhone = null
      d.contactMode = null
      d.contactName = null
      d.showSources = false
      resetRoute(d)
      d.step = "start"
      break
    case "so": {
      if (d.step !== "orderer" || !d.source) return NONE
      const picked = arg === NOBODY ? null : d.orderers[arg]
      if (arg !== NOBODY && !picked) return NONE
      d.orderer = picked?.name ?? null
      d.ordererPhone = picked?.phone ?? null
      const past = await history()
      d.billing = picked?.billing ?? lastBilling(past, d.source, d.orderer)
      toRoute(d, past)
      break
    }
    case "sp": {
      const origin = d.origins[arg]
      if (!origin) return NONE
      pickOrigin(d, await history(), origin)
      break
    }
    case "sbo":
      resetRoute(d)
      d.step = "origin"
      break
    case "sr": {
      const route = d.routes[arg]
      if (!route) return NONE
      d.origin = route.origin
      d.destination = route.destination
      afterRoute(d, await history())
      break
    }
    case "sh":
      if (d.step !== "hospital" || arg < 0 || arg >= d.hospitals.length) return NONE
      d.picked = d.picked.includes(arg) ? d.picked.filter((i) => i !== arg) : [...d.picked, arg]
      break
    case "shd":
      if (d.step !== "hospital" || d.picked.length === 0 || !d.origin) return NONE
      d.destination = joinHospitals(d.picked.map((i) => d.hospitals[i]))
      afterRoute(d, await history())
      break
    case "sk":
      if (!d.pasteOrigin || !d.pasteDestination) return NONE
      d.origin = d.pasteOrigin
      d.destination = d.pasteDestination
      afterRoute(d, await history())
      break
    case "sri":
      resetRoute(d)
      d.step = "await_route"
      break
    case "sdi":
      d.destination = null
      d.step = "await_dest"
      break
    case "sch": {
      // 경로 다시: 붙여넣은 경로가 있어도 고르기부터
      d.pasteOrigin = null
      d.pasteDestination = null
      const past = await history()
      resetRoute(d)
      d.origins = clientOrigins(asHistory(past), groupKey(d))
      d.step = d.origins.length > 0 ? "origin" : "await_route"
      break
    }
    case "sa": {
      const amount = d.amounts[arg]
      if (amount === undefined || d.step !== "amount") return NONE
      d.supply = amount
      afterAmount(d)
      break
    }
    case "sam":
      d.supply = null
      d.step = "amount"
      break
    case "sn": {
      if (d.step !== "contact") return NONE
      const picked = arg === NOBODY ? null : d.contacts[arg]
      if (arg !== NOBODY && !picked) return NONE
      d.contactName = picked?.name ?? ""
      d.contactPhone = picked?.phone ?? null
      d.step = "final"
      break
    }
    case "sm": {
      const payment = PAYMENTS[arg]
      if (!payment) return NONE
      d.payment = payment
      break
    }
    case "st": {
      const offset = arg - DATE_BASE
      if (offset < -DATE_PAST || offset > DATE_FUTURE) return NONE
      d.saleDate = shiftDay(getTodayInSeoul(), offset)
      d.pickDate = false
      break
    }
    case "sd":
      d.pickDate = !d.pickDate
      break
    case "sbl":
      d.step = "await_billing"
      break
    case "sbn":
      d.billing = null
      d.step = "final"
      break
  }
  await saveDraft(supabase, id, d)
  return { reply: d.messageId !== null ? editReply(chatId, id, d) : null }
}

// ───────── 글 ─────────

const WAITING: Step[] = ["orderer", "await_route", "await_dest", "amount", "contact", "await_billing"]

/** 가장 최근 초안이 글을 기다리는 매출이면 그 글로 이어 간다(30분 안). 처리했으면 true */
export async function handleSaleText(chatId: number, lines: string[]): Promise<boolean> {
  if (lines.length === 0) return false
  const supabase = createAdminClient()
  const { data: found } = await supabase
    .from("telegram_dispatch_drafts")
    .select("id, data")
    .eq("chat_id", chatId)
    .gte("updated_at", new Date(Date.now() - AWAIT_MINUTES * 60_000).toISOString())
    .order("updated_at", { ascending: false })
    .limit(1)
  const row = found?.[0]
  const d = row?.data as unknown as SaleDraft | undefined
  if (!row || !d || d.kind !== "sale" || !WAITING.includes(d.step)) return false

  const reply = async (text: string) => {
    await callTelegram("sendMessage", { chat_id: chatId, text })
    return true
  }
  const text = lines.join(" ")

  if (d.step === "orderer") {
    const typed = parseContactText(text)
    if (!typed || !d.source) return reply("❓ 오더자 이름을 못 읽었어요. 예: 홍길동 (번호까지: 홍길동 010-1234-5678)")
    const known = d.orderers.find((o) => o.name === typed.name)
    d.orderer = typed.name
    d.ordererPhone = typed.phone ?? known?.phone ?? null
    const past = await loadSales(supabase, d)
    d.billing = known?.billing ?? lastBilling(past, d.source, d.orderer)
    toRoute(d, past)
  } else if (d.step === "amount") {
    const amount = parseTypedAmount(lines[0])
    if (amount === null) return reply("❓ 금액을 못 읽었어요. 숫자만 보내 주세요. 예: 30 → 30만")
    if (amount > MAX_AMOUNT) return reply("⚠️ 금액이 너무 커요. 다시 보내 주세요.")
    d.supply = amount
    afterAmount(d)
  } else if (d.step === "contact") {
    const typed = parseContactText(text)
    if (!typed) return reply("❓ 담당자 이름을 못 읽었어요. 예: 홍길동 (번호까지: 홍길동 010-1234-5678)")
    const known = d.contacts.find((c) => c.name.replace(/\s/g, "") === typed.name.replace(/\s/g, ""))
    d.contactName = typed.name
    d.contactPhone = typed.phone ?? known?.phone ?? null
    d.step = "final"
  } else if (d.step === "await_billing") {
    d.billing = text.trim().slice(0, 50) || null
    d.step = "final"
  } else if (d.step === "await_dest") {
    d.destination = text.trim()
    afterRoute(d, await loadSales(supabase, d))
  } else {
    const route = parseRouteText(lines)
    if (!route) return reply("❓ 경로를 못 읽었어요. 예: 평택-이천 (또는 두 줄로 상차지/하차지)")
    ;[d.origin, d.destination] = route
    afterRoute(d, await loadSales(supabase, d))
  }

  // 글을 보낸 뒤라 버튼 메시지는 아래에 새로 띄우고, 위 메시지의 버튼은 없앤다
  const oldMessage = d.messageId
  const [newMessage] = await Promise.all([
    sendNew(chatId, row.id, d),
    oldMessage !== null
      ? callTelegram("editMessageReplyMarkup", {
          chat_id: chatId,
          message_id: oldMessage,
          reply_markup: { inline_keyboard: [] },
        })
      : null,
  ])
  d.messageId = newMessage
  await saveDraft(supabase, row.id, d)
  return true
}

/** 붙여넣은 차량번호가 사장님 차인지 — 메모 "내 차량정보" 기준 */
export { isMyPlate } from "@/lib/telegram/sale-suggest"
