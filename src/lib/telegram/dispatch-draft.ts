import "server-only"

import { revalidatePath } from "next/cache"

import { recordAuditLog } from "@/lib/audit/log"
import { getTodayInSeoul } from "@/lib/date"
import { createAdminClient } from "@/lib/supabase/admin"
import type { DropoffType } from "@/lib/supabase/database.types"
import { callTelegram, SELECTED } from "@/lib/telegram/bot"
import {
  clientOrigins,
  contactPlan,
  hourLabel,
  parseTimeText,
  timeLabel,
  parseContactText,
  rankContacts,
  skipLoadStep,
  topTimes,
  feeFor,
  guessClientByRoute,
  hospitalMode,
  matchRoutesByWords,
  routeWords,
  joinHospitals,
  originDestinations,
  parseFreightAndFee,
  parseTypedAmount,
  rankClients,
  routeDriverAmounts,
  routeKey,
  type ContactPlan,
  type HistoryRow,
  type RouteOption,
} from "@/lib/telegram/dispatch-suggest"
import { changeLines, driverChanges, type DriverFields } from "@/lib/telegram/driver-fix"
import { ROUTE_SPLIT, type DriverText } from "@/lib/telegram/driver-text"
import { findVehicle, plateCore, type ParsedDispatch } from "@/lib/telegram/parse-dispatch"
import { MAX_AMOUNT } from "@/lib/telegram/parse-sale"
import { saveDispatch, sendClientText } from "@/lib/telegram/save-dispatch"

/**
 * 버튼 배차: 기사 문자를 붙여넣으면 거래처 → 상차지 → 하차지(우영은 병원 골라 담기) → 운임 → 날짜를 버튼으로 골라 등록한다.
 * 경로는 기사가 보낸 글자 그대로가 아니라 내가 쓰던 경로(지난 배차 기록)에서 고른다 — 배차 목록에서 같은 경로로 묶이게.
 * 고르는 중인 내용은 telegram_dispatch_drafts에 두고, 버튼에는 "d?:초안번호:번호"만 담는다(64바이트 제한).
 *
 * 운임: 기사 문자의 금액·운임 칸에 넣는 숫자 = 기사 운임. 저장하는 운임(freight_amount) = 거래처 청구 운임 = 기사 운임 + 수수료.
 * 수수료는 같은 거래처·같은 경로의 지난 수수료(조은푸드처럼 수수료 있는 거래처만).
 *
 * 빠르게: 버튼 응답(answerCallbackQuery)은 웹훅이 받자마자 보내고(route.ts),
 * 화면 고치기는 웹훅 응답에 실어 보내(텔레그램 왕복 한 번 절약), 배차 기록은 필요한 단계에서 그 거래처 것만 읽는다.
 */

type Step =
  | "client"
  | "match"
  | "origin"
  | "dest"
  | "hospital"
  | "await_route"
  | "await_dest"
  | "amount"
  | "contact"
  | "time"
  | "minute"
  | "cargo"
  | "unit"
  | "pallet"
  | "box"
  | "date"

type DraftData = {
  step: Step
  driverName: string | null
  plateNo: string
  phone: string | null
  vehicleId: string | null
  /** 기사 문자에 있던 기사 운임 */
  driverAmount: number | null
  origin: string | null
  destination: string | null
  /** 기사 문자에 있던 경로(참고로 보여 주고, [기사 문자대로]로 쓸 수 있다) */
  driverOrigin: string | null
  driverDestination: string | null
  /** 운임 단계에 띄울 기사 운임 후보 */
  amounts: number[]
  /** 청구 운임(기사 운임 + 수수료) */
  freight: number | null
  fee: number
  date: string | null
  dropoff: DropoffType
  cargoNote: string | null
  weightTon: number | null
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
  /** 날짜 선택(여러 날) 화면 */
  /** 날짜 화면에서 펼친 고르기: 상차일(load) / 하차일(drop). 예전 초안은 true(=상차일) */
  pickDate?: boolean | "load" | "drop"
  /** 고른 상차일(없으면 기사 문자 날짜, 그것도 없으면 오늘) */
  loadDate?: string
  /** 하차일을 날짜로 고른 경우(상차 다음다음 날 이후) — 익착으로 저장하고 비고에 "하차 12/12(금)" */
  dropDate?: string | null
  /** 담당자: 없음(조은물류처럼) / 자동(한 명) / 고르기(아토무역처럼) */
  contactMode?: ContactPlan["mode"]
  contacts?: { name: string; phone: string | null }[]
  contactName?: string | null
  contactPhone?: string | null
  contactChosen?: boolean
  /** 상차 시간(0~23). null = 표기 안함 */
  loadHour?: number | null
  /** 상차 분(0~59, 없으면 정각) */
  loadMinute?: number | null
  /** 고른 시(다음은 분 화면) */
  pickHour?: number
  /** 상차 시간·물량을 정했음(표기 안함 포함) — 다시 묻지 않는다 */
  timeSet?: boolean
  cargoSet?: boolean
  /** 이 거래처는 상차 시간·물량을 늘 안 적음 → 단계 건너뜀(날짜 화면 버튼으로는 적을 수 있다) */
  skipTime?: boolean
  skipCargo?: boolean
  /** 상차 시간 버튼 첫 줄(많이 쓴 시각, 하루 중 분), 모든 시간 펼침 */
  times?: number[]
  /** 예전 초안(시만) */
  hours?: number[]
  allHours?: boolean
  /** 물량 고르는 중: 냉동/냉장 */
  cargoKind?: string
  /** 같은 차량의 고친 기사 문자가 와서 바꾼 점(다음 버튼까지 화면 위에 보인다) */
  fixNote?: string[]
  /** [따로 새 배차]를 누르면 되돌릴 예전 값과, 새 배차로 시작할 고친 문자 */
  fixUndo?: DriverFields & { freight: number | null; amounts: number[] }
  fixDriver?: DriverText
  /** 기사 문자의 낱말(지난 경로와 맞춰 본다) */
  driverWords?: string[]
  /** 기사 문자 낱말과 맞는 지난 경로가 없어 새 경로를 받는 중 */
  noMatch?: boolean
  messageId: number | null
}

/** 웹훅 응답에 실어 보낼 텔레그램 요청 */
export type WebhookReply = { method: string } & Record<string, unknown>

type Admin = ReturnType<typeof createAdminClient>

const AWAIT_MINUTES = 30
/** 날짜 버튼: dt:초안:(오늘부터 며칠 + DATE_BASE), 문자 날짜는 DATE_TYPED */
const DATE_BASE = 50
const DATE_TYPED = 9
const DATE_PAST = 7
const DATE_FUTURE = 14
/** 하차일 날짜 선택: 상차일부터 며칠 뒤까지 */
const DROP_DAYS = 7
const NO_CONTACT = 99
/** 상차 시간·물량 [표기 안함] */
const NO_VALUE = 99

/** 배차 기록(최근 것 먼저). 거래처를 알면 그 거래처 것만 — 버튼마다 빠르게 */
async function loadHistory(supabase: Admin, clientId: string | null): Promise<HistoryRow[]> {
  const days = clientId ? 365 : 180
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
  let query = supabase
    .from("dispatches")
    .select(
      "client_id, dispatch_date, origin, destination, freight_amount, fee_amount, contact_name, contact_phone, load_hour, load_minute, cargo_note, created_at"
    )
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

export const won = (n: number) => {
  if (n % 10_000 === 0) return `${n / 10_000}만`
  if (n % 1_000 === 0 && n >= 10_000) return `${(n / 10_000).toFixed(1).replace(/\.0$/, "")}만`
  return `${n.toLocaleString("ko-KR")}원`
}
const WEEK = ["일", "월", "화", "수", "목", "금", "토"]

export function shiftDay(today: string, days: number): string {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function dayLabel(date: string): string {
  const weekday = WEEK[new Date(`${date}T00:00:00Z`).getUTCDay()]
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}(${weekday})`
}

/** 상차일: 고른 날 → 기사 문자 날짜 → 오늘 */
function loadDateOf(d: DraftData): string {
  return d.loadDate ?? d.date ?? getTodayInSeoul()
}

/** 하차일: 날짜로 고른 날, 아니면 당착=상차일 / 익착=다음 날 */
function dropDateOf(d: DraftData): string {
  return d.dropDate ?? shiftDay(loadDateOf(d), d.dropoff === "NEXT_DAY" ? 1 : 0)
}

function dropText(d: DraftData): string {
  if (d.dropDate) return `${dayLabel(d.dropDate)} 하차`
  return `${d.dropoff === "NEXT_DAY" ? "익착" : "당착"} · ${dayLabel(dropDateOf(d))}`
}

// ───────── 화면(메시지 + 버튼) ─────────

export type Button = { text: string; callback_data: string }

export function rows(buttons: Button[], perRow: number): Button[][] {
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
  if (d.clientId) {
    const who = d.contactName ? ` · 담당 ${d.contactName}` : ""
    lines.push(`거래처: ${d.clientName ?? "?"}${who}${d.guessed ? " (경로로 찾음)" : ""}`)
  }
  if (d.origin && d.destination) lines.push(`경로: ${d.origin} → ${d.destination}`)
  else if (d.origin) lines.push(`상차지: ${d.origin}`)
  if (d.timeSet && d.loadHour !== null && d.loadHour !== undefined)
    lines.push(`⏰ 상차 ${timeLabel(d.loadHour, d.loadMinute)}`)
  if (d.cargoNote) lines.push(`📦 물량 ${d.cargoNote}`)
  if (d.freight !== null) {
    lines.push(
      d.fee
        ? `운임: ${won(d.freight)} (기사 ${won(d.freight - d.fee)} + 수수료 ${won(d.fee)})`
        : `운임: ${won(d.freight)}`
    )
  }
  return lines
}

function render(id: number, d: DraftData): { text: string; keyboard: Button[][] } {
  const view = renderStep(id, d)
  if (!d.fixNote?.length) return view
  return {
    text: ["✏️ 고친 기사 문자로 바꿨어요", ...d.fixNote, "", view.text].join("\n"),
    keyboard: d.fixDriver
      ? [...view.keyboard, [{ text: "↩️ 고치지 말고 따로 새 배차로", callback_data: `dfs:${id}` }]]
      : view.keyboard,
  }
}

function renderStep(id: number, d: DraftData): { text: string; keyboard: Button[][] } {
  const head = header(d)
  const stop: Button = { text: "그만두기", callback_data: `dx:${id}` }
  const changeClient: Button = { text: "거래처 바꾸기", callback_data: `dcc:${id}` }
  const changeRoute: Button = { text: "경로 바꾸기", callback_data: `dbr:${id}` }
  const asDriver: Button[] =
    d.driverOrigin && d.driverDestination ? [{ text: "기사 문자대로", callback_data: `dk:${id}` }] : []

  switch (d.step) {
    case "client":
      return {
        text: [...head, "", "거래처를 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.clientIds.map((_, i) => ({ text: d.clientNames[i] ?? "?", callback_data: `dc:${id}:${i}` })),
            2
          ),
          [{ text: "다른 거래처 ▸", callback_data: `dca:${id}` }],
          [stop],
        ],
      }
    case "match":
      return {
        text: [...head, "", "🔎 기사 문자와 맞는 지난 경로예요. 골라 주세요."].join("\n"),
        keyboard: [
          ...d.routes.map((r, i) => [{ text: `${r.origin} → ${r.destination}`, callback_data: `drm:${id}:${i}` }]),
          [
            { text: "📋 지난 경로 전체", callback_data: `dro:${id}` },
            { text: "✏️ 직접 입력", callback_data: `dri:${id}` },
          ],
          ...(asDriver.length > 0 ? [asDriver] : []),
          [changeClient, stop],
        ],
      }
    case "origin":
      return {
        text: [...head, "", "상차지를 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.origins.map((origin, i) => ({ text: origin, callback_data: `dp:${id}:${i}` })),
            2
          ),
          [{ text: "✏️ 직접 입력", callback_data: `dri:${id}` }, ...asDriver],
          [changeClient, stop],
        ],
      }
    case "dest":
      return {
        text: [...head, "", "하차지를 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.routes.map((r, i) => ({ text: r.destination, callback_data: `dr:${id}:${i}` })),
            2
          ),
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
              return { text: order >= 0 ? `${order + 1}. ${name}` : name, callback_data: `dh:${id}:${i}` }
            }),
            3
          ),
          ...(picked.length > 0 ? [[{ text: `👉 다 골랐어요 (${picked.length}곳)`, callback_data: `dhd:${id}` }]] : []),
          [{ text: "✏️ 직접 입력", callback_data: `dri:${id}` }, changeClient],
          [stop],
        ],
      }
    }
    case "await_route":
      return {
        text: [
          ...head,
          "",
          d.noMatch ? "기사 문자와 맞는 지난 경로가 없어요." : null,
          "✏️ 경로를 보내 주세요. 예: 평택-이천 (또는 두 줄로 상차지/하차지)",
        ]
          .filter((line) => line !== null)
          .join("\n"),
        keyboard: [
          ...(d.noMatch ? [[...asDriver, { text: "📋 지난 경로 전체", callback_data: `dro:${id}` }]] : []),
          [changeClient, stop],
        ],
      }
    case "await_dest":
      return {
        text: [...head, "", "✏️ 하차지를 보내 주세요."].join("\n"),
        keyboard: [[changeClient, stop]],
      }
    case "amount": {
      const feeNote = d.fee ? ` 수수료 ${won(d.fee)}은 자동으로 더해요.` : ""
      const pairNote = "\n운임·수수료를 같이 쓰려면 쉼표로: 30,3 → 운임 30만·수수료 3만"
      return {
        text: [...head, "", `💰 기사 운임을 고르거나 숫자만 보내 주세요. 예: 26 → 26만.${feeNote}${pairNote}`].join(
          "\n"
        ),
        keyboard: [
          ...rows(
            d.amounts.map((amount, i) => ({
              text: i === 0 && amount === d.driverAmount ? `기사 문자 ${won(amount)}` : won(amount),
              callback_data: `da:${id}:${i}`,
            })),
            3
          ),
          [{ text: "운임 없이 진행", callback_data: `dna:${id}` }, changeRoute],
          [stop],
        ],
      }
    }
    case "contact":
      return {
        text: [...head, "", "담당자를 고르거나 이름을 보내 주세요. (예: 홍길동, 번호까지: 홍길동 010-1234-5678)"].join(
          "\n"
        ),
        keyboard: [
          ...rows(
            (d.contacts ?? []).map((c, i) => ({ text: c.name, callback_data: `dn:${id}:${i}` })),
            3
          ),
          [{ text: "담당자 없이", callback_data: `dn:${id}:${NO_CONTACT}` }, stop],
        ],
      }
    case "time": {
      const times = d.times ?? []
      const chosen = d.timeSet && d.loadHour != null ? d.loadHour * 60 + (d.loadMinute ?? 0) : null
      const hourButton = (h: number): Button => ({
        text: `${d.timeSet && d.loadHour === h ? SELECTED : ""}${hourLabel(h)}`,
        callback_data: `dqh:${id}:${h}`,
      })
      return {
        text: [
          ...head,
          "",
          times.length > 0
            ? "⏰ 상차 시간: 지난번 시각을 누르거나, 시를 고르면 분을 골라요. (9:30처럼 보내도 돼요)"
            : "⏰ 상차 시간: 시를 고르면 분을 골라요. (9:30처럼 보내도 돼요)",
        ].join("\n"),
        keyboard: [
          ...rows(
            times.map((t) => ({
              text: `${chosen === t ? SELECTED : ""}${timeLabel(Math.floor(t / 60), t % 60)}`,
              callback_data: `dqt:${id}:${t}`,
            })),
            3
          ),
          ...(d.allHours
            ? rows(
                Array.from({ length: 24 }, (_, h) => hourButton(h)),
                6
              )
            : [[hourButton(7), hourButton(18), { text: "다른 시간 ▾", callback_data: `dqa:${id}` }]]),
          [{ text: "표기 안함", callback_data: `dq:${id}:${NO_VALUE}` }],
          [stop],
        ],
      }
    }
    case "minute": {
      const h = d.pickHour ?? 0
      const minuteButton = (m: number): Button => ({
        text: m ? `${hourLabel(h)} ${m}분` : `${hourLabel(h)} 정각`,
        callback_data: `dmi:${id}:${m}`,
      })
      return {
        text: [...head, "", `⏰ ${hourLabel(h)} — 분을 골라 주세요. (다른 분은 숫자로: 5 → ${hourLabel(h)} 05분)`].join(
          "\n"
        ),
        keyboard: [
          ...rows([0, 10, 20, 30, 40, 50].map(minuteButton), 3),
          [{ text: "◀ 시 다시 고르기", callback_data: `dqe:${id}` }],
          [stop],
        ],
      }
    }
    case "cargo":
      return {
        text: [...head, "", "📦 물량을 골라 주세요."].join("\n"),
        keyboard: [
          [
            { text: "냉동", callback_data: `dw:${id}:0` },
            { text: "냉장", callback_data: `dw:${id}:1` },
          ],
          [{ text: "표기 안함", callback_data: `dw:${id}:${NO_VALUE}` }],
          [stop],
        ],
      }
    case "unit":
      return {
        text: [...head, "", `📦 ${d.cargoKind ?? ""} — 파렛인가요, 박스인가요?`].join("\n"),
        keyboard: [
          [
            { text: "파렛 (p)", callback_data: `du:${id}:0` },
            { text: "박스 (b)", callback_data: `du:${id}:1` },
          ],
          [{ text: "◂ 냉동·냉장 다시", callback_data: `dwe:${id}` }, stop],
        ],
      }
    case "box":
      return {
        text: [
          ...head,
          "",
          `📦 ${d.cargoKind ?? ""} 박스 수를 숫자로 보내 주세요. 예: 15 → ${d.cargoKind ?? ""}15b`,
        ].join("\n"),
        keyboard: [[{ text: "◂ 냉동·냉장 다시", callback_data: `dwe:${id}` }, stop]],
      }
    case "pallet":
      return {
        text: [...head, "", `📦 ${d.cargoKind ?? ""} 몇 p인가요?`].join("\n"),
        keyboard: [
          ...rows(
            Array.from({ length: 16 }, (_, i) => ({
              text: `${d.cargoKind ?? ""}${i + 1}p`,
              callback_data: `dy:${id}:${i + 1}`,
            })),
            4
          ),
          [{ text: "◂ 냉동·냉장 다시", callback_data: `dwe:${id}` }, stop],
        ],
      }
    case "date": {
      const today = getTodayInSeoul()
      const load = loadDateOf(d)
      const title = (text: string): Button[] => [{ text, callback_data: `dz:${id}` }]
      const check = (on: boolean, text: string) => `${on ? SELECTED : ""}${text}`
      const ask = ["", `📦 상차일: ${dayLabel(load)}`, `🚚 하차: ${dropText(d)}`, "", "맞으면 [등록]을 눌러 주세요."]

      if (d.pickDate === "drop") {
        const days = Array.from({ length: DROP_DAYS + 1 }, (_, n) => n)
        return {
          text: [...head, ...ask.slice(0, 3), "", "🚚 하차일을 골라 주세요."].join("\n"),
          keyboard: [
            title("🚚 하차일 (상차일부터)"),
            ...rows(
              days.map((n) => {
                const date = shiftDay(load, n)
                const label = n === 0 ? `당착 ${dayLabel(date)}` : n === 1 ? `익착 ${dayLabel(date)}` : dayLabel(date)
                return { text: check(dropDateOf(d) === date, label), callback_data: `dj:${id}:${n}` }
              }),
              2
            ),
            [{ text: "◂ 뒤로", callback_data: `dd:${id}:2` }, stop],
          ],
        }
      }
      if (d.pickDate) {
        const offsets = Array.from({ length: DATE_PAST + DATE_FUTURE + 1 }, (_, i) => i - DATE_PAST)
        return {
          text: [...head, ...ask.slice(0, 3), "", "📦 상차일을 골라 주세요."].join("\n"),
          keyboard: [
            title("📦 상차일"),
            ...rows(
              offsets.map((n) => {
                const date = shiftDay(today, n)
                const label = n === 0 ? `오늘 ${dayLabel(date)}` : n === 1 ? `내일 ${dayLabel(date)}` : dayLabel(date)
                return { text: check(load === date, label), callback_data: `dt:${id}:${n + DATE_BASE}` }
              }),
              3
            ),
            [{ text: "◂ 뒤로", callback_data: `dd:${id}:2` }, stop],
          ],
        }
      }
      const tomorrow = shiftDay(today, 1)
      const otherLoad = load !== today && load !== tomorrow
      const custom = d.dropDate ?? null
      return {
        text: [...head, ...ask].join("\n"),
        keyboard: [
          title("📦 상차일"),
          [
            { text: check(load === today, `오늘 ${dayLabel(today)}`), callback_data: `dt:${id}:${DATE_BASE}` },
            {
              text: check(load === tomorrow, `내일 ${dayLabel(tomorrow)}`),
              callback_data: `dt:${id}:${DATE_BASE + 1}`,
            },
            { text: otherLoad ? `${SELECTED}${dayLabel(load)}` : "📅 날짜 선택", callback_data: `dd:${id}:0` },
          ],
          title("🚚 하차"),
          [
            { text: check(!custom && d.dropoff === "SAME_DAY", "당착"), callback_data: `do:${id}:0` },
            { text: check(!custom && d.dropoff === "NEXT_DAY", "익착"), callback_data: `do:${id}:1` },
            { text: custom ? `${SELECTED}${dayLabel(custom)}` : "📅 날짜 선택", callback_data: `dd:${id}:1` },
          ],
          [{ text: "✅ 등록하기 ✅", callback_data: `dg:${id}` }],
          [
            {
              text: `⏰ ${d.loadHour !== null && d.loadHour !== undefined ? timeLabel(d.loadHour, d.loadMinute) : "상차 시간"}`,
              callback_data: `dqe:${id}`,
            },
            { text: `📦 ${d.cargoNote ?? "물량"}`, callback_data: `dwe:${id}` },
          ],
          [changeRoute, changeClient],
          [stop],
        ],
      }
    }
  }
}

/** 버튼 메시지를 새로 보낸다(처음, 또는 글을 보낸 뒤) */
async function sendNew(chatId: number, id: number, d: DraftData): Promise<number | null> {
  const { text, keyboard } = render(id, d)
  const res = await callTelegram("sendMessage", { chat_id: chatId, text, reply_markup: { inline_keyboard: keyboard } })
  const json = (await res.json().catch(() => null)) as { result?: { message_id?: number } } | null
  return json?.result?.message_id ?? null
}

/** 누른 버튼의 메시지를 고치는 요청(웹훅 응답에 실어 보낸다) */
function editReply(chatId: number, id: number, d: DraftData): WebhookReply {
  const { text, keyboard } = render(id, d)
  return {
    method: "editMessageText",
    chat_id: chatId,
    message_id: d.messageId,
    text,
    reply_markup: { inline_keyboard: keyboard },
  }
}

// ───────── 단계 진행 ─────────

/** 경로를 처음부터 다시 고르게 */
function resetRoute(d: DraftData) {
  d.origin = null
  d.destination = null
  d.freight = null
  d.fee = 0
}

/**
 * 거래처가 정해진 뒤: 상차지 고르기(우영처럼 병원이면 병원 골라 담기).
 * 기사 문자 경로가 지난 기록과 똑같아 거래처를 알아낸 경우만 바로 운임으로.
 */
function afterClient(d: DraftData, history: HistoryRow[]) {
  if (!d.clientId) {
    d.step = "client"
    return
  }
  applyContactPlan(d, history)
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
  // 기사 문자에 지난 경로와 같은 낱말이 있으면 그 경로들을 먼저, 하나도 없으면 새 경로를 받는다
  if (d.driverWords?.length) {
    const matched = matchRoutesByWords(history, d.clientId, d.driverWords)
    if (matched.length > 0) {
      d.routes = matched
      d.step = "match"
      return
    }
    // 기사 문자에 경로가 있는데 맞는 게 없으면 새 경로(경로 없이 다른 말만 있으면 지난 경로에서 고르기)
    if (d.driverOrigin && d.driverDestination) {
      d.noMatch = true
      d.step = "await_route"
      return
    }
  }
  originFlow(d, history)
}

/** 지난 상차지 → 하차지 고르기 */
function originFlow(d: DraftData, history: HistoryRow[]) {
  if (!d.clientId) return
  d.noMatch = false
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

/** 경로가 정해진 뒤: 수수료 자동, 운임 고르기(기사 문자 금액 + 같은 경로의 지난 기사 운임) */
function afterRoute(d: DraftData, history: HistoryRow[]) {
  if (!d.clientId || !d.origin || !d.destination) return
  d.fee = feeFor(history, d.clientId, d.origin, d.destination)
  const past = routeDriverAmounts(history, d.clientId, d.origin, d.destination)
  d.amounts = [...(d.driverAmount !== null ? [d.driverAmount] : []), ...past.filter((a) => a !== d.driverAmount)].slice(
    0,
    6
  )
  d.freight = null
  d.pickDate = false
  d.skipTime = skipLoadStep(history, d.clientId, (r) => r.load_hour !== null && r.load_hour !== undefined)
  d.skipCargo = skipLoadStep(history, d.clientId, (r) => Boolean(r.cargo_note))
  d.times = topTimes(history, d.clientId)
  d.step = "amount"
}

/** 그 거래처의 담당자 규칙을 적용(고르기면 운임 다음에 담당자 단계) */
function applyContactPlan(d: DraftData, history: HistoryRow[]) {
  if (!d.clientId) return
  const plan = contactPlan(history, d.clientId)
  d.contactMode = plan.mode
  d.contactChosen = false
  d.contactName = plan.mode === "auto" ? plan.name : null
  d.contactPhone = plan.mode === "auto" ? plan.phone : null
  // 버튼 순서: 최근 배차에 자주 쓴 담당자 먼저, 이어서 거래처 정보에만 있는 담당자
  if (plan.mode === "pick") d.contacts = rankContacts(history, d.clientId, d.contacts ?? [])
}

/** 운임 다음: 담당자를 골라야 하는 거래처면 담당자, 아니면 상차 시간·물량·날짜 */
function afterAmount(d: DraftData) {
  if (d.contactMode === "pick" && !d.contactChosen) d.step = "contact"
  else afterContact(d)
}

/** 상차 시각(하루 중 분)을 정하고 다음 단계로 */
function setTime(d: DraftData, t: number) {
  d.loadHour = Math.floor(t / 60)
  d.loadMinute = t % 60 || null
  d.timeSet = true
  d.allHours = false
  afterContact(d)
}

/** 담당자 다음: 상차 시간 → 물량(기사 문자에 냉동·냉장이 있으면 건너뜀) → 날짜 */
function afterContact(d: DraftData) {
  if (!d.timeSet && !d.skipTime) d.step = "time"
  else if (!d.cargoSet && !d.skipCargo && !/^(냉동|냉장)/.test(d.cargoNote ?? "")) d.step = "cargo"
  else d.step = "date"
}

function setAmount(d: DraftData, driverAmount: number) {
  d.freight = driverAmount + d.fee
  afterAmount(d)
}

/** 거래처 담당자 목록(정렬 순서대로) */
async function loadContacts(supabase: Admin, clientId: string) {
  const { data } = await supabase
    .from("client_contacts")
    .select("name, phone")
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .order("sort_order")
  return data ?? []
}

function toParsed(d: DraftData, date: string): ParsedDispatch {
  return {
    dispatch_date: date,
    client_id: d.clientId as string,
    client_name: d.clientName ?? "",
    contact_name: d.contactName ?? null,
    contact_phone: d.contactName ? (d.contactPhone ?? null) : null,
    origin: d.origin as string,
    destination: d.destination as string,
    dropoff_type: d.dropoff,
    pallet_count: null,
    weight_ton: d.weightTon,
    cargo_box_type: null,
    cargo_note: d.cargoNote,
    load_hour: d.timeSet ? (d.loadHour ?? null) : null,
    load_minute: d.timeSet && d.loadHour != null ? (d.loadMinute ?? 0) : null,
    vehicle_id: d.vehicleId,
    plate_no_snapshot: d.plateNo,
    driver_name_snapshot: d.driverName,
    driver_phone_snapshot: d.phone,
    freight_amount: d.freight,
    fee_amount: d.fee,
    // 기사 문자의 나머지(날짜 등)는 비고에 넣지 않는다(사용자 요청). 하차일을 날짜로 고른 경우만 비고에
    memo: d.dropDate ? `하차 ${dayLabel(d.dropDate)}` : null,
  }
}

function finalSummary(d: DraftData, date: string): string[] {
  return [...header({ ...d, step: "date" }), `상차 ${dayLabel(date)} · 하차 ${dropText({ ...d, loadDate: date })}`]
}

/**
 * 저장(웹훅 응답을 보낸 뒤 뒤에서 돈다 — 버튼은 이미 "등록 중"으로 바뀜).
 * 초안은 부른 쪽에서 이미 지웠다(두 번 눌림 방지).
 */
async function finish(chatId: number, d: DraftData, date: string) {
  const edit = (status: string) =>
    d.messageId !== null
      ? callTelegram("editMessageText", {
          chat_id: chatId,
          message_id: d.messageId,
          text: [...finalSummary(d, date), "", status].join("\n"),
        })
      : null
  const parsed = toParsed(d, date)
  if (parsed.freight_amount !== null && parsed.freight_amount > MAX_AMOUNT) {
    await edit("⚠️ 금액이 너무 커요. 등록하지 않았어요.")
    return
  }
  const savedId = await saveDispatch(chatId, parsed)
  await edit(savedId ? "✅ 등록했어요 (아래)" : "⚠️ 등록하지 못했어요 (아래 안내)")
}

export async function saveDraft(supabase: Admin, id: number, d: DraftData) {
  await supabase
    .from("telegram_dispatch_drafts")
    .update({ data: d as unknown as Record<string, unknown>, updated_at: new Date().toISOString() })
    .eq("id", id)
}

// ───────── 시작 · 버튼 · 글 ─────────

export async function startDispatchDraft(chatId: number, driver: DriverText) {
  const supabase = createAdminClient()
  const [history, clientsRes, vehiclesRes, contactsRes] = await Promise.all([
    loadHistory(supabase, null),
    supabase.from("clients").select("id, name").is("deleted_at", null),
    supabase.from("vehicles").select("id, plate_no, driver_name, driver_phone").is("deleted_at", null),
    supabase.from("client_contacts").select("client_id, name, phone").is("deleted_at", null).order("sort_order"),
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
    amounts: [],
    freight: null,
    fee: 0,
    date: driver.date,
    dropoff: driver.dropoff ?? "SAME_DAY",
    cargoNote: driver.cargoNote,
    weightTon: driver.weightTon,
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
    driverWords: routeWords([driver.origin, driver.destination, ...driver.rest]),
    messageId: null,
  }
  // 기사 문자 경로가 지난 배차 경로와 똑같고 그 거래처가 한 곳뿐이면 그 거래처·그 경로로
  if (d.origin && d.destination) {
    const guess = guessClientByRoute(history, d.origin, d.destination)
    if (guess) {
      d.clientId = guess
      d.clientName = nameOf(guess)
      d.guessed = true
      d.contacts = (contactsRes.data ?? [])
        .filter((c) => c.client_id === guess)
        .map((c) => ({ name: c.name, phone: c.phone }))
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
      .insert({ chat_id: chatId, data: d as unknown as Record<string, unknown> })
      .select("id")
      .single(),
  ])
  const { data: row, error } = insert
  if (error || !row) throw new Error(`버튼 배차를 시작하지 못했습니다: ${error?.message}`)

  d.messageId = await sendNew(chatId, row.id, d)
  await saveDraft(supabase, row.id, d)
}

type Query = {
  id: string
  data?: string
  message?: { chat: { id: number }; message_id: number }
}

/**
 * 버튼 처리. 버튼 응답(answerCallbackQuery)은 route.ts가 이미 보냈다.
 * 화면을 고칠 게 있으면 그 요청을 돌려준다(웹훅 응답으로 보냄).
 */
export type CallbackResult = {
  /** 웹훅 응답으로 바로 보낼 화면 고치기 */
  reply: WebhookReply | null
  /** 응답을 보낸 뒤 뒤에서 할 일(저장 등) */
  later?: () => Promise<void>
}

export const NONE: CallbackResult = { reply: null }

export async function handleDraftCallback(chatId: number, query: Query): Promise<CallbackResult> {
  if (/^df[ysn]:\d+$/.test(query.data ?? "")) return handleFixCallback(chatId, query)
  const match = (query.data ?? "").match(
    /^(dc|dca|dp|dr|drm|dro|dri|ddi|dbo|dbr|dk|dh|dhd|da|dn|dq|dqt|dqh|dmi|dqa|dqe|dw|dwe|du|dy|dt|dd|do|dj|dg|dz|dcc|dna|dx):(\d+)(?::(\d+))?$/
  )
  if (!match) return NONE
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
  if (!row) {
    // 이미 끝난 배차의 버튼 — 버튼만 없앤다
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
  const d = row.data as unknown as DraftData
  d.origins ??= []
  d.amounts ??= []
  if (query.message) d.messageId = query.message.message_id
  clearFix(d)

  if (action === "dg") {
    if (d.step !== "date") return NONE
    const date = loadDateOf(d)
    // 두 번 눌러도 한 건만: 초안을 먼저 지우고, 지운 쪽만 저장한다
    const { data: claimed } = await supabase.from("telegram_dispatch_drafts").delete().eq("id", id).select("id")
    if (!claimed || claimed.length === 0) return NONE
    // 버튼은 바로 "등록 중"으로 바꾸고(웹훅 응답), 저장은 뒤에서
    const reply: WebhookReply | null =
      d.messageId !== null
        ? {
            method: "editMessageText",
            chat_id: chatId,
            message_id: d.messageId,
            text: [...finalSummary(d, date), "", "⏳ 등록 중…"].join("\n"),
          }
        : null
    return { reply, later: () => finish(chatId, d, date) }
  }

  // 제목 줄(📦 상차일 · 🚚 하차)은 누를 것이 아님
  if (action === "dz") return NONE

  if (action === "dx") {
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

  // 배차 기록은 필요한 단계에서만, 그 거래처 것만
  let historyCache: HistoryRow[] | null = null
  const history = async () => (historyCache ??= await loadHistory(supabase, d.clientId))

  switch (action) {
    case "dc": {
      const clientId = d.clientIds[arg]
      if (!clientId) return NONE
      d.clientId = clientId
      d.clientName = d.clientNames[arg] ?? null
      d.guessed = false
      const [past, contacts] = await Promise.all([history(), loadContacts(supabase, clientId)])
      d.contacts = contacts
      afterClient(d, past)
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
      d.contactMode = undefined
      d.contacts = []
      d.contactName = null
      d.contactPhone = null
      d.guessed = false
      d.origin = d.driverOrigin
      d.destination = d.driverDestination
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
      if (!origin) return NONE
      pickOrigin(d, await history(), origin)
      break
    }
    case "dbo":
      resetRoute(d)
      d.step = "origin"
      break
    case "dr": {
      const route = d.routes[arg]
      if (!route) return NONE
      d.origin = route.origin
      d.destination = route.destination
      afterRoute(d, await history())
      break
    }
    case "drm": {
      const route = d.routes[arg]
      if (!route) return NONE
      d.origin = route.origin
      d.destination = route.destination
      afterRoute(d, await history())
      break
    }
    case "dro":
      resetRoute(d)
      originFlow(d, await history())
      break
    case "dk":
      if (!d.driverOrigin || !d.driverDestination) return NONE
      d.origin = d.driverOrigin
      d.destination = d.driverDestination
      afterRoute(d, await history())
      break
    case "dri":
      resetRoute(d)
      d.noMatch = false
      d.step = "await_route"
      break
    case "ddi":
      d.destination = null
      d.step = "await_dest"
      break
    case "dh": {
      if (arg < 0 || arg >= d.hospitals.length) return NONE
      d.picked = d.picked.includes(arg) ? d.picked.filter((i) => i !== arg) : [...d.picked, arg]
      break
    }
    case "dhd": {
      if (d.picked.length === 0) return NONE
      d.origin = d.hospitalOrigin
      d.destination = joinHospitals(d.picked.map((i) => d.hospitals[i]))
      afterRoute(d, await history())
      break
    }
    case "da": {
      const amount = d.amounts[arg]
      if (amount === undefined || d.step !== "amount") return NONE
      setAmount(d, amount)
      break
    }
    case "dna":
      // 운임이 비면 수수료만 남지 않게
      d.fee = 0
      d.freight = null
      afterAmount(d)
      break
    case "dq": {
      if (arg !== NO_VALUE && (arg < 0 || arg > 23)) return NONE
      d.loadHour = arg === NO_VALUE ? null : arg
      d.loadMinute = null
      d.timeSet = true
      d.allHours = false
      afterContact(d)
      break
    }
    case "dqt": {
      if (arg < 0 || arg >= 24 * 60) return NONE
      setTime(d, arg)
      break
    }
    case "dqh":
      if (arg < 0 || arg > 23) return NONE
      d.pickHour = arg
      d.allHours = false
      d.step = "minute"
      break
    case "dmi":
      if (![0, 10, 20, 30, 40, 50].includes(arg) || d.pickHour === undefined || d.step !== "minute") return NONE
      setTime(d, d.pickHour * 60 + arg)
      break
    case "dqa":
      d.allHours = !d.allHours
      break
    case "dqe":
      d.step = "time"
      break
    case "dw":
      if (arg === NO_VALUE) {
        d.cargoNote = null
        d.cargoSet = true
        afterContact(d)
      } else if (arg === 0 || arg === 1) {
        d.cargoKind = arg === 0 ? "냉동" : "냉장"
        d.step = "unit"
      } else return NONE
      break
    case "dwe":
      d.step = "cargo"
      break
    case "du":
      if ((arg !== 0 && arg !== 1) || !d.cargoKind) return NONE
      d.step = arg === 0 ? "pallet" : "box"
      break
    case "dy":
      if (arg < 1 || arg > 16 || !d.cargoKind) return NONE
      d.cargoNote = `${d.cargoKind}${arg}p`
      d.cargoSet = true
      afterContact(d)
      break
    case "dn": {
      if (d.step !== "contact") return NONE
      const picked = arg === NO_CONTACT ? null : (d.contacts ?? [])[arg]
      if (arg !== NO_CONTACT && !picked) return NONE
      d.contactName = picked?.name ?? null
      d.contactPhone = picked?.phone ?? null
      d.contactChosen = true
      afterContact(d)
      break
    }
    case "dt": {
      // 상차일 고르기(등록은 [등록]으로)
      if (d.step !== "date") return NONE
      const offset = arg - DATE_BASE
      const date =
        arg === DATE_TYPED
          ? d.date
          : offset >= -DATE_PAST && offset <= DATE_FUTURE
            ? shiftDay(getTodayInSeoul(), offset)
            : null
      if (!date) return NONE
      d.loadDate = date
      d.dropDate = null
      d.pickDate = false
      break
    }
    case "dd":
      d.pickDate = arg === 1 ? "drop" : arg === 2 ? false : "load"
      break
    case "do":
      d.dropoff = arg === 1 ? "NEXT_DAY" : "SAME_DAY"
      d.dropDate = null
      d.pickDate = false
      break
    case "dj": {
      // 하차일 날짜로: 당일 = 당착, 다음 날 = 익착, 그 뒤 = 익착 + 비고 "하차 12/12(금)"
      if (arg < 0 || arg > DROP_DAYS) return NONE
      d.dropoff = arg === 0 ? "SAME_DAY" : "NEXT_DAY"
      d.dropDate = arg >= 2 ? shiftDay(loadDateOf(d), arg) : null
      d.pickDate = false
      break
    }
  }
  await saveDraft(supabase, id, d)
  return { reply: d.messageId !== null ? editReply(chatId, id, d) : null }
}

/** "평택-이천" 또는 두 줄 → [상차지, 하차지] */
export function parseRouteText(lines: string[]): [string, string] | null {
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
  // 매출·지출 버튼 초안은 sale-draft·expense-draft가 처리한다
  if ((row?.data as { kind?: string } | undefined)?.kind) return false
  const waiting = row ? (row.data as unknown as DraftData).step : null
  if (
    !row ||
    (waiting !== "await_route" &&
      waiting !== "await_dest" &&
      waiting !== "amount" &&
      waiting !== "contact" &&
      waiting !== "time" &&
      waiting !== "minute" &&
      waiting !== "box")
  ) {
    return false
  }
  const d = row.data as unknown as DraftData
  d.amounts ??= []
  clearFix(d)

  if (d.step === "amount" && parseFreightAndFee(lines[0])) {
    // "30,3" → 청구 운임 30만·수수료 3만 그대로(거래처에 보낼 운임이 30만)
    const pair = parseFreightAndFee(lines[0]) as { freight: number; fee: number }
    if (pair.freight > MAX_AMOUNT) {
      await callTelegram("sendMessage", { chat_id: chatId, text: "⚠️ 금액이 너무 커요. 다시 보내 주세요." })
      return true
    }
    d.fee = pair.fee
    d.freight = pair.freight
    afterAmount(d)
  } else if (d.step === "amount") {
    const amount = parseTypedAmount(lines[0])
    if (amount === null) {
      await callTelegram("sendMessage", {
        chat_id: chatId,
        text: "❓ 운임을 못 읽었어요. 숫자만 보내 주세요. 예: 26 → 26만 (없으면 위의 [운임 없이 진행])",
      })
      return true
    }
    if (amount + d.fee > MAX_AMOUNT) {
      await callTelegram("sendMessage", { chat_id: chatId, text: "⚠️ 금액이 너무 커요. 다시 보내 주세요." })
      return true
    }
    setAmount(d, amount)
  } else if (d.step === "box") {
    // 박스 수: "15" "15b" "15박스" → 냉동15b
    const match = lines[0].trim().match(/^(\d{1,4})\s*(?:b|박스|box)?$/i)
    const count = match ? Number(match[1]) : 0
    if (!count) {
      await callTelegram("sendMessage", { chat_id: chatId, text: "❓ 박스 수를 숫자로 보내 주세요. 예: 15" })
      return true
    }
    d.cargoNote = `${d.cargoKind ?? ""}${count}b`
    d.cargoSet = true
    afterContact(d)
  } else if (d.step === "time" || d.step === "minute") {
    // 분 화면에서 숫자 1~2자리만 보내면 그 시의 분으로
    const onlyMinute = d.step === "minute" && /^\d{1,2}분?$/.test(lines[0].trim())
    const m = onlyMinute ? Number(lines[0].trim().replace("분", "")) : null
    const t = m !== null ? (m <= 59 ? (d.pickHour ?? 0) * 60 + m : null) : parseTimeText(lines[0])
    if (t === null) {
      await callTelegram("sendMessage", {
        chat_id: chatId,
        text: "❓ 시간을 못 읽었어요. 예: 9:30, 0930, 9시30분 (정각은 버튼)",
      })
      return true
    }
    setTime(d, t)
  } else if (d.step === "contact") {
    // 담당자 이름을 적어 보냄 → 이 배차의 담당자로(배차 기록에 남아 다음부터 버튼으로 뜬다)
    const typed = parseContactText(lines.join(" "))
    if (!typed) {
      await callTelegram("sendMessage", {
        chat_id: chatId,
        text: "❓ 담당자 이름을 못 읽었어요. 예: 홍길동 (번호까지: 홍길동 010-1234-5678)",
      })
      return true
    }
    const known = (d.contacts ?? []).find((c) => c.name.replace(/\s/g, "") === typed.name.replace(/\s/g, ""))
    d.contactName = typed.name
    d.contactPhone = typed.phone ?? known?.phone ?? null
    d.contactChosen = true
    afterContact(d)
  } else if (d.step === "await_dest") {
    d.destination = lines.join(" ")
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
    afterRoute(d, await loadHistory(supabase, d.clientId))
  }
  // 글을 보낸 뒤라 버튼 메시지는 새로 아래에 띄운다(위 메시지의 버튼은 없앤다)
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

// ───────── 고친 기사 문자 ─────────

/** 다음 버튼·글에서는 고침 안내를 내린다 */
function clearFix(d: DraftData) {
  delete d.fixNote
  delete d.fixUndo
  delete d.fixDriver
}

/** 자동화가 같은 문자를 두 번 넘기는 경우: 이 시간 안의 같은 내용은 무시 */
const SAME_TEXT_MINUTES = 3

export type DriverTextResult = "started" | "updated" | "duplicate" | "asked"

/**
 * 기사 문자가 왔을 때(붙여넣기·아이폰 단축어). 오늘 같은 차량으로
 * - 등록 중인 배차가 있으면: 내용이 다르면 고친 문자로 보고 그 화면에 반영해 아래로 다시 띄운다.
 *   똑같으면 단축어는 무시, 붙여넣기는 그 화면을 아래로 다시 띄운다.
 * - 오늘 등록한 배차가 있고 이름·전화가 다르면: [이걸로 고치기][따로 새 배차][무시]로 묻는다.
 * - 그 밖에는 새 버튼 배차.
 */
export async function receiveDriverText(
  chatId: number,
  driver: DriverText,
  source: "sms" | "paste"
): Promise<DriverTextResult> {
  const supabase = createAdminClient()
  const todayStart = `${getTodayInSeoul()}T00:00:00+09:00`
  const core = plateCore(driver.plateNo)

  // 1) 등록 중인 배차
  const { data: drafts } = await supabase
    .from("telegram_dispatch_drafts")
    .select("id, data")
    .eq("chat_id", chatId)
    .gte("created_at", todayStart)
    .order("updated_at", { ascending: false })
  const open = (drafts ?? []).find((r) => {
    const data = r.data as { kind?: string; plateNo?: string }
    return !data.kind && typeof data.plateNo === "string" && plateCore(data.plateNo) === core
  })
  if (open) {
    const d = open.data as unknown as DraftData
    d.amounts ??= []
    const before: DriverFields = {
      driverName: d.driverName,
      phone: d.phone,
      driverAmount: d.driverAmount,
      origin: d.driverOrigin,
      destination: d.driverDestination,
    }
    const changes = driverChanges(before, driver)
    if (changes.length === 0 && source === "sms") return "duplicate"
    clearFix(d)
    if (changes.length > 0) {
      d.fixUndo = { ...before, freight: d.freight, amounts: [...d.amounts] }
      d.fixDriver = driver
      d.fixNote = changeLines(changes)
      applyDriver(d, driver)
    }
    await moveDown(
      supabase,
      chatId,
      open.id,
      d,
      changes.length > 0 ? "✏️ 고친 기사 문자가 와서 아래 화면으로 옮겼어요." : "↓ 아래에서 이어서 해 주세요."
    )
    return "updated"
  }

  // 2) 오늘 등록한 배차
  const { data: saved } = await supabase
    .from("dispatches")
    .select(
      "id, plate_no_snapshot, driver_name_snapshot, driver_phone_snapshot, vehicle_id, origin, destination, created_at"
    )
    .is("deleted_at", null)
    .gte("created_at", todayStart)
    .order("created_at", { ascending: false })
    .limit(50)
  const done = (saved ?? []).find((r) => r.plate_no_snapshot && plateCore(r.plate_no_snapshot) === core)
  if (done) {
    const changes = driverChanges(
      {
        driverName: done.driver_name_snapshot,
        phone: done.driver_phone_snapshot,
        driverAmount: null,
        origin: null,
        destination: null,
      },
      { ...driver, driverAmount: null, origin: null, destination: null }
    )
    if (changes.length > 0) {
      const fix: FixRequest = {
        kind: "dfix",
        dispatchId: done.id,
        vehicleId: done.vehicle_id,
        oldName: done.driver_name_snapshot,
        oldPhone: done.driver_phone_snapshot,
        driver,
        lines: changeLines(changes),
      }
      const { data: row } = await supabase
        .from("telegram_dispatch_drafts")
        .insert({ chat_id: chatId, data: fix as unknown as Record<string, unknown> })
        .select("id")
        .single()
      if (row) {
        await callTelegram("sendMessage", {
          chat_id: chatId,
          text: [
            "✏️ 오늘 등록한 배차와 기사 정보가 달라요",
            `🚚 ${done.plate_no_snapshot} · ${done.origin} → ${done.destination}`,
            ...fix.lines,
            "",
            "등록한 배차를 고칠까요? (다른 운행이면 [따로 새 배차])",
          ].join("\n"),
          reply_markup: {
            inline_keyboard: [
              [{ text: "✅ 이걸로 고치기", callback_data: `dfy:${row.id}` }],
              [
                { text: "따로 새 배차", callback_data: `dfs:${row.id}` },
                { text: "무시", callback_data: `dfn:${row.id}` },
              ],
            ],
          },
        })
        return "asked"
      }
    } else if (source === "sms" && Date.now() - new Date(done.created_at).getTime() < SAME_TEXT_MINUTES * 60_000) {
      return "duplicate"
    }
  }

  await startDispatchDraft(chatId, driver)
  return "started"
}

/** 고친 문자의 값으로 바꾼다(문자에 있는 것만). 고른 거래처·경로·시간은 그대로. */
function applyDriver(d: DraftData, driver: DriverText) {
  if (driver.driverName) d.driverName = driver.driverName
  if (driver.phone) d.phone = driver.phone
  if (driver.origin && driver.destination) {
    d.driverOrigin = driver.origin
    d.driverDestination = driver.destination
    // 아직 거래처를 안 골랐으면 경로도 문자대로
    if (!d.clientId) {
      d.origin = driver.origin
      d.destination = driver.destination
    }
  }
  if (driver.driverAmount !== null) {
    d.driverAmount = driver.driverAmount
    d.amounts = [driver.driverAmount, ...d.amounts.filter((a) => a !== driver.driverAmount)]
    if (d.freight !== null) d.freight = driver.driverAmount + d.fee
  }
}

/** 위 버튼 메시지는 안내만 남기고, 화면을 대화 맨 아래로 다시 띄운다 */
async function moveDown(supabase: Admin, chatId: number, id: number, d: DraftData, note: string) {
  const oldMessage = d.messageId
  const [newMessage] = await Promise.all([
    sendNew(chatId, id, d),
    oldMessage !== null
      ? callTelegram("editMessageText", { chat_id: chatId, message_id: oldMessage, text: note })
      : null,
  ])
  d.messageId = newMessage
  await saveDraft(supabase, id, d)
}

type FixRequest = {
  kind: "dfix"
  dispatchId: string
  vehicleId: string | null
  oldName: string | null
  oldPhone: string | null
  driver: DriverText
  lines: string[]
}

/** dfy(고치기)·dfs(따로 새 배차)·dfn(무시) */
async function handleFixCallback(chatId: number, query: Query): Promise<CallbackResult> {
  const [action, idText] = (query.data ?? "").split(":")
  const id = Number(idText)
  const messageId = query.message?.message_id ?? null
  const supabase = createAdminClient()
  const { data: row } = await supabase
    .from("telegram_dispatch_drafts")
    .select("data")
    .eq("id", id)
    .eq("chat_id", chatId)
    .maybeSingle()
  const edit = (text: string): WebhookReply | null =>
    messageId !== null ? { method: "editMessageText", chat_id: chatId, message_id: messageId, text } : null
  if (!row) {
    return {
      reply:
        messageId !== null
          ? {
              method: "editMessageReplyMarkup",
              chat_id: chatId,
              message_id: messageId,
              reply_markup: { inline_keyboard: [] },
            }
          : null,
    }
  }

  // 등록 중인 화면의 [따로 새 배차]: 이 화면은 예전 값으로 되돌리고, 고친 문자로 새 배차
  const data = row.data as { kind?: string }
  if (!data.kind) {
    const d = row.data as unknown as DraftData
    if (action !== "dfs" || !d.fixUndo || !d.fixDriver) return NONE
    const undo = d.fixUndo
    const driver = d.fixDriver
    d.driverName = undo.driverName
    d.phone = undo.phone
    d.driverAmount = undo.driverAmount
    d.driverOrigin = undo.origin
    d.driverDestination = undo.destination
    if (!d.clientId) {
      d.origin = undo.origin
      d.destination = undo.destination
    }
    d.freight = undo.freight
    d.amounts = undo.amounts
    clearFix(d)
    if (messageId !== null) d.messageId = messageId
    return {
      reply: editReply(chatId, id, d),
      later: async () => {
        await saveDraft(supabase, id, d)
        await startDispatchDraft(chatId, driver)
      },
    }
  }
  if (data.kind !== "dfix") return NONE
  const fix = row.data as unknown as FixRequest
  // 두 번 눌러도 한 번만
  const { data: claimed } = await supabase.from("telegram_dispatch_drafts").delete().eq("id", id).select("id")
  if (!claimed || claimed.length === 0) return NONE
  const summary = ["✏️ 기사 정보", ...fix.lines]

  if (action === "dfn") return { reply: edit([...summary, "", "그대로 뒀어요."].join("\n")) }
  if (action === "dfs") {
    return {
      reply: edit([...summary, "", "따로 새 배차로 시작했어요 (아래)."].join("\n")),
      later: () => startDispatchDraft(chatId, fix.driver),
    }
  }
  return {
    reply: edit([...summary, "", "⏳ 고치는 중…"].join("\n")),
    later: async () => {
      const ok = await fixSavedDispatch(supabase, fix)
      if (messageId !== null) {
        await callTelegram("editMessageText", {
          chat_id: chatId,
          message_id: messageId,
          text: [
            ...summary,
            "",
            ok
              ? "✅ 등록한 배차를 고쳤어요. 거래처 글을 다시 보내요 (아래)."
              : "⚠️ 고치지 못했어요. 앱에서 고쳐 주세요.",
          ].join("\n"),
        })
      }
      if (ok) await sendClientText(supabase, chatId, fix.dispatchId)
    },
  }
}

/** 등록한 배차의 기사 이름·전화를 고친다. 차량 정보도 예전 값 그대로였으면 같이 고친다. */
async function fixSavedDispatch(supabase: Admin, fix: FixRequest): Promise<boolean> {
  const patch: { driver_name_snapshot?: string; driver_phone_snapshot?: string } = {}
  if (fix.driver.driverName) patch.driver_name_snapshot = fix.driver.driverName
  if (fix.driver.phone) patch.driver_phone_snapshot = fix.driver.phone
  const { error } = await supabase.from("dispatches").update(patch).eq("id", fix.dispatchId).is("deleted_at", null)
  if (error) {
    console.error("telegram driver fix failed", error)
    return false
  }
  await recordAuditLog(supabase, {
    tableName: "dispatches",
    recordId: fix.dispatchId,
    action: "UPDATE",
    beforeData: { driver_name_snapshot: fix.oldName, driver_phone_snapshot: fix.oldPhone },
    afterData: patch,
  })

  if (fix.vehicleId) {
    const { data: vehicle } = await supabase
      .from("vehicles")
      .select("driver_name, driver_phone")
      .eq("id", fix.vehicleId)
      .maybeSingle()
    const vehiclePatch: { driver_name?: string; driver_phone?: string } = {}
    if (vehicle && patch.driver_name_snapshot && vehicle.driver_name === fix.oldName)
      vehiclePatch.driver_name = patch.driver_name_snapshot
    if (vehicle && patch.driver_phone_snapshot && vehicle.driver_phone === fix.oldPhone)
      vehiclePatch.driver_phone = patch.driver_phone_snapshot
    if (Object.keys(vehiclePatch).length > 0) {
      const { error: vehicleError } = await supabase.from("vehicles").update(vehiclePatch).eq("id", fix.vehicleId)
      if (vehicleError) console.error("telegram vehicle fix failed", vehicleError)
      else {
        await recordAuditLog(supabase, {
          tableName: "vehicles",
          recordId: fix.vehicleId,
          action: "UPDATE",
          beforeData: { driver_name: vehicle?.driver_name, driver_phone: vehicle?.driver_phone },
          afterData: vehiclePatch,
        })
        revalidatePath("/vehicles")
      }
    }
  }
  revalidatePath("/")
  revalidatePath("/dispatches")
  return true
}
