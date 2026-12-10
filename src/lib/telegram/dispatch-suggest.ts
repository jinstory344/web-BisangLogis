/**
 * 버튼 배차에서 보여 줄 후보를 지난 배차 기록으로 만든다(순수 함수 — 테스트 가능).
 * 거래처마다 경로가 정해져 있어서 거래처를 먼저 고르고, 그 거래처의 경로를 띄운다.
 */

export type HistoryRow = {
  client_id: string | null
  dispatch_date: string
  origin: string
  destination: string
  freight_amount: number | null
  fee_amount: number
  contact_name?: string | null
  contact_phone?: string | null
  /** 상차 시간(0~23) */
  load_hour?: number | null
  load_minute?: number | null
  cargo_note?: string | null
  created_at?: string
}

/** 상차 시간·물량 단계를 연 날(이 뒤로 등록한 배차로 거래처마다 필요한지 배운다) */
export const LOAD_STEPS_SINCE = "2026-12-09T09:00:00Z"

/**
 * 거래처마다 상차 시간·물량 단계를 건너뛸지: 단계를 연 뒤 그 거래처 배차가 2건 이상인데
 * 하나도 적지 않았으면(늘 [표기 안함]) 건너뛴다. 날짜 화면의 버튼으로는 언제든 적을 수 있다.
 */
export function skipLoadStep(
  history: HistoryRow[],
  clientId: string,
  has: (row: HistoryRow) => boolean,
  since = LOAD_STEPS_SINCE
): boolean {
  const recent = history.filter((r) => r.client_id === clientId && (r.created_at ?? "") >= since)
  return recent.length >= 2 && !recent.some(has)
}

/** 상차 시간 버튼 첫 줄: 그 거래처에서 많이 쓴 시간 2개, 없으면 07시·18시 */
export function topHours(history: HistoryRow[], clientId: string): number[] {
  const count = new Map<number, number>()
  for (const r of history) {
    if (r.client_id !== clientId || r.load_hour === null || r.load_hour === undefined) continue
    count.set(r.load_hour, (count.get(r.load_hour) ?? 0) + 1)
  }
  const top = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([h]) => h)
  const out = top.slice(0, 2)
  for (const h of [7, 18]) if (out.length < 2 && !out.includes(h)) out.push(h)
  return out.sort((a, b) => a - b)
}

/** 9 → "09시" */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, "0")}시`
}

/** (9, 30) → "09시 30분", (9, 0) → "09시" */
export function timeLabel(hour: number, minute?: number | null): string {
  return minute ? `${hourLabel(hour)} ${String(minute).padStart(2, "0")}분` : hourLabel(hour)
}

/** 거래처에서 한 번이라도 쓴 상차 시각(하루 중 분: 9시 30분 = 570), 많이 쓴 8개까지 시각 순. 없으면 [] */
export function topTimes(history: HistoryRow[], clientId: string): number[] {
  const count = new Map<number, number>()
  for (const r of history) {
    if (r.client_id !== clientId || r.load_hour === null || r.load_hour === undefined) continue
    const t = r.load_hour * 60 + (r.load_minute ?? 0)
    count.set(t, (count.get(t) ?? 0) + 1)
  }
  const out = [...count.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([t]) => t)
    .slice(0, 8)
  return out.sort((a, b) => a - b)
}

/**
 * 적어 보낸 상차 시각 → 하루 중 분. "9:30" "09:30" "0930" "930" "9시30분" "9시 반" "9시" "9" → 570 등.
 * 못 읽으면 null.
 */
export function parseTimeText(text: string): number | null {
  const t = text.replace(/\s+/g, "").replace(/분$/, "")
  let h: number
  let m = 0
  let match: RegExpMatchArray | null
  if ((match = t.match(/^(\d{1,2})[:.;시](\d{1,2}|반)?$/))) {
    h = Number(match[1])
    m = match[2] === "반" ? 30 : Number(match[2] ?? 0)
  } else if ((match = t.match(/^(\d{1,4})$/))) {
    const digits = match[1]
    if (digits.length <= 2) h = Number(digits)
    else {
      h = Number(digits.slice(0, -2))
      m = Number(digits.slice(-2))
    }
  } else return null
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  return h * 60 + m
}

export type RouteOption = {
  origin: string
  destination: string
  /** 지난번 청구 운임 */
  freight: number | null
  /** 지난번 수수료 */
  fee: number
  count: number
}

const key = (text: string) => text.replace(/[\s,·]/g, "").toLowerCase()

export function routeKey(origin: string, destination: string): string {
  return `${key(origin)}→${key(destination)}`
}

/** 최근에 많이 배차한 거래처 순서 (같으면 더 최근) */
export function rankClients(history: HistoryRow[], limit = 10): string[] {
  const stats = new Map<string, { count: number; last: string }>()
  for (const row of history) {
    if (!row.client_id) continue
    const s = stats.get(row.client_id) ?? { count: 0, last: "" }
    s.count += 1
    if (row.dispatch_date > s.last) s.last = row.dispatch_date
    stats.set(row.client_id, s)
  }
  return [...stats.entries()]
    .sort((a, b) => b[1].count - a[1].count || b[1].last.localeCompare(a[1].last))
    .slice(0, limit)
    .map(([id]) => id)
}

/**
 * 한 거래처의 경로 후보. 자주 쓴 것 먼저, 같으면 최근. 운임·수수료는 가장 최근 값.
 * history는 최근 것이 앞에 오도록 정렬돼 있어야 한다.
 */
export function clientRoutes(history: HistoryRow[], clientId: string, limit = 8): RouteOption[] {
  const map = new Map<string, RouteOption & { last: string }>()
  for (const row of history) {
    if (row.client_id !== clientId) continue
    const k = routeKey(row.origin, row.destination)
    const found = map.get(k)
    if (found) {
      found.count += 1
      continue
    }
    map.set(k, {
      origin: row.origin,
      destination: row.destination,
      freight: row.freight_amount,
      fee: row.fee_amount,
      count: 1,
      last: row.dispatch_date,
    })
  }
  return [...map.values()]
    .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last))
    .slice(0, limit)
    .map(({ last: _last, ...route }) => route)
}

/** 한 거래처의 상차지 후보: 자주 쓴 것 먼저, 같으면 최근 (history는 최근 것이 앞) */
export function clientOrigins(history: HistoryRow[], clientId: string, limit = 12): string[] {
  const map = new Map<string, { origin: string; count: number; first: number }>()
  history.forEach((row, index) => {
    if (row.client_id !== clientId) return
    const k = key(row.origin)
    const found = map.get(k)
    if (found) found.count += 1
    else map.set(k, { origin: row.origin, count: 1, first: index })
  })
  return [...map.values()]
    .sort((a, b) => b.count - a.count || a.first - b.first)
    .slice(0, limit)
    .map((o) => o.origin)
}

/** 그 거래처·그 상차지로 간 하차지 후보(지난 운임·수수료 포함) */
export function originDestinations(history: HistoryRow[], clientId: string, origin: string, limit = 24): RouteOption[] {
  const k = key(origin)
  return clientRoutes(
    history.filter((r) => key(r.origin) === k),
    clientId,
    limit
  )
}

export type ContactPlan = { mode: "none" } | { mode: "auto"; name: string; phone: string | null } | { mode: "pick" }

/**
 * 담당자 정하기 (그 거래처 최근 배차 30건 기준).
 * - 대부분 담당자 없이 등록했으면 없음 (조은물류·올기·우영처럼)
 * - 담당자가 두 명 넘게 섞여 있으면 고르기 (아토무역처럼)
 * - 한 명이면 그 사람
 */
export function contactPlan(history: HistoryRow[], clientId: string): ContactPlan {
  const recent = history.filter((r) => r.client_id === clientId).slice(0, 30)
  const named = recent.filter((r) => r.contact_name)
  if (named.length === 0 || named.length * 2 <= recent.length) return { mode: "none" }
  const names = new Set(named.map((r) => r.contact_name))
  if (names.size >= 2) return { mode: "pick" }
  return { mode: "auto", name: named[0].contact_name as string, phone: named[0].contact_phone ?? null }
}

export type ContactOption = { name: string; phone: string | null }

/**
 * 담당자 버튼 순서: 그 거래처 최근 배차에 자주 쓴 담당자 먼저(같으면 더 최근),
 * 이어서 거래처 정보에 등록만 된 담당자. 봇에서 이름을 적어 등록한 담당자도 배차 기록에 남으니 다음부터 여기 뜬다.
 * 번호는 거래처 정보의 번호, 없으면 배차에 적힌 가장 최근 번호.
 */
export function rankContacts(
  history: HistoryRow[],
  clientId: string,
  registered: ContactOption[],
  limit = 9
): ContactOption[] {
  const norm = (v: string) => v.replace(/\s/g, "")
  const stats = new Map<string, { name: string; phone: string | null; count: number; first: number }>()
  history.slice(0, 200).forEach((row, index) => {
    if (row.client_id !== clientId || !row.contact_name) return
    const k = norm(row.contact_name)
    const s = stats.get(k)
    if (s) {
      s.count += 1
      s.phone ??= row.contact_phone ?? null
    } else {
      stats.set(k, { name: row.contact_name, phone: row.contact_phone ?? null, count: 1, first: index })
    }
  })
  const used = [...stats.values()].sort((a, b) => b.count - a.count || a.first - b.first)
  const out: ContactOption[] = used.map((s) => ({
    name: s.name,
    phone: registered.find((r) => norm(r.name) === norm(s.name))?.phone ?? s.phone,
  }))
  for (const r of registered) {
    if (!out.some((o) => norm(o.name) === norm(r.name))) out.push({ name: r.name, phone: r.phone })
  }
  return out.slice(0, limit)
}

/** 담당자 이름 입력: "홍길동" 또는 "홍길동 010-1234-5678" */
export function parseContactText(text: string): ContactOption | null {
  const phoneMatch = text.match(/01\d[-\s.]?\d{3,4}[-\s.]?\d{4}/)
  let phone: string | null = null
  if (phoneMatch) {
    const digits = phoneMatch[0].replace(/\D/g, "")
    phone =
      digits.length === 11
        ? `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`
        : `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`
  }
  const name = (phoneMatch ? text.replace(phoneMatch[0], " ") : text)
    .replace(/^담당자?[:：]?\s*/, "")
    .replace(/\s+/g, " ")
    .trim()
  if (!name || name.length > 20 || /^\d+$/.test(name)) return null
  return { name, phone }
}

/** 같은 거래처·같은 경로의 지난 기사 운임(청구 운임 − 수수료), 최근 것부터 겹치지 않게 */
export function routeDriverAmounts(
  history: HistoryRow[],
  clientId: string,
  origin: string,
  destination: string,
  limit = 4
): number[] {
  const k = routeKey(origin, destination)
  const out: number[] = []
  for (const row of history) {
    if (row.client_id !== clientId || row.freight_amount === null) continue
    if (routeKey(row.origin, row.destination) !== k) continue
    const amount = row.freight_amount - row.fee_amount
    if (amount > 0 && !out.includes(amount)) out.push(amount)
    if (out.length >= limit) break
  }
  return out
}

/** 운임 입력: "26" → 26만, "26.5" → 26만5천, "260000"·"26만" → 그대로 */
export function parseTypedAmount(text: string): number | null {
  const t = text
    .replace(/\s/g, "")
    .replace(/^(?:기사)?운임/, "")
    .replace(/원$/, "")
  const bare = t.match(/^(\d+(?:\.\d+)?)$/)
  if (bare) {
    const n = Number(bare[1])
    if (n <= 0) return null
    return n < 1000 ? Math.round(n * 10_000) : Number.isInteger(n) ? n : null
  }
  const m = t.match(/^(\d[\d,]*(?:\.\d+)?)(만|천)$/)
  if (m) return Math.round(Number(m[1].replace(/,/g, "")) * (m[2] === "만" ? 10_000 : 1_000))
  const comma = t.match(/^\d{1,3}(?:,\d{3})+$/)
  return comma ? Number(t.replace(/,/g, "")) : null
}

/**
 * 운임·수수료를 같이 적은 글: "30,3" → 청구 운임 30만·수수료 3만(기사 운임 27만). "30만,3만"·"30, 0"도 된다.
 * "260,000"처럼 천 단위 쉼표뿐이거나 수수료가 운임보다 크면 null.
 */
export function parseFreightAndFee(text: string): { freight: number; fee: number } | null {
  const t = text.replace(/\s/g, "").replace(/원/g, "")
  if (/^\d{1,3}(?:,\d{3})+$/.test(t)) return null
  const m = t.match(/^([^,]+),([^,]+)$/)
  if (!m) return null
  const freight = parseTypedAmount(m[1])
  const fee = /^0+$/.test(m[2]) ? 0 : parseTypedAmount(m[2])
  if (freight === null || fee === null || fee >= freight) return null
  return { freight, fee }
}

/** 경로가 정확히 같은 지난 배차의 거래처가 한 곳뿐이면 그 거래처 */
export function guessClientByRoute(history: HistoryRow[], origin: string, destination: string): string | null {
  const k = routeKey(origin, destination)
  const ids = new Set(
    history.filter((r) => r.client_id && routeKey(r.origin, r.destination) === k).map((r) => r.client_id as string)
  )
  return ids.size === 1 ? [...ids][0] : null
}

/**
 * 수수료 자동: 같은 거래처·같은 경로의 가장 최근 수수료.
 * 처음 가는 경로면 그 거래처 최근 배차 대부분에 수수료가 있을 때만 가장 최근 수수료, 아니면 0.
 */
export function feeFor(history: HistoryRow[], clientId: string, origin: string, destination: string): number {
  const k = routeKey(origin, destination)
  const mine = history.filter((r) => r.client_id === clientId)
  const same = mine.find((r) => routeKey(r.origin, r.destination) === k)
  if (same) return same.fee_amount
  const recent = mine.slice(0, 10)
  const withFee = recent.filter((r) => r.fee_amount > 0)
  return recent.length > 0 && withFee.length * 2 > recent.length ? withFee[0].fee_amount : 0
}

// ───────── 병원 골라 담기 (우영로지스처럼 하차지가 여러 병원) ─────────

const HOSPITAL = /병원/

/** "칠곡경북대,영남대병원(+리턴)" → ["칠곡경북대", "영남대"] */
export function splitHospitals(destination: string): string[] {
  return destination
    .replace(/\([^)]*\)/g, "")
    .split(/[,，]/)
    .map((name) => name.trim().replace(/병원$/, "").trim())
    .filter((name) => name.length >= 2)
}

export type HospitalMode = { origin: string; hospitals: string[] }

/**
 * 그 거래처 최근 하차지의 절반 넘게 "병원"이 들어 있으면 병원 골라 담기로.
 * 상차지는 가장 많이 쓴 곳(예: 피셔), 병원은 많이 간 순.
 */
export function hospitalMode(history: HistoryRow[], clientId: string, limit = 24): HospitalMode | null {
  const mine = history.filter((r) => r.client_id === clientId)
  if (mine.length === 0) return null
  const withHospital = mine.filter((r) => HOSPITAL.test(r.destination))
  if (withHospital.length * 2 <= mine.length) return null

  const origins = new Map<string, number>()
  const hospitals = new Map<string, { count: number; first: number }>()
  withHospital.forEach((row, index) => {
    origins.set(row.origin, (origins.get(row.origin) ?? 0) + 1)
    for (const name of splitHospitals(row.destination)) {
      const h = hospitals.get(name) ?? { count: 0, first: index }
      h.count += 1
      hospitals.set(name, h)
    }
  })
  const origin = [...origins.entries()].sort((a, b) => b[1] - a[1])[0][0]
  const names = [...hospitals.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)
    .slice(0, limit)
    .map(([name]) => name)
  return { origin, hospitals: names }
}

/** 고른 순서대로 "칠곡경북대,부산대병원" — 끝에만 "병원" */
export function joinHospitals(names: string[]): string {
  return names.length === 0 ? "" : `${names.join(",")}병원`
}

/** 경로 맞추기에서 빼는 흔한 낱말(어디에나 있어서 맞춰 봐야 소용없음) */
const ROUTE_STOP_WORDS = new Set([
  "물류",
  "센터",
  "물류센터",
  "냉동",
  "냉장",
  "상차",
  "하차",
  "운임",
  "기사",
  "차량",
  "오늘",
  "내일",
  "당착",
  "익착",
  "부탁",
  "드립니다",
  "입니다",
])

/** 기사 문자 조각들에서 경로를 맞춰 볼 낱말(두 글자 이상, 숫자·번호 빼고) */
export function routeWords(pieces: (string | null | undefined)[]): string[] {
  const words = new Set<string>()
  for (const piece of pieces) {
    for (const word of (piece ?? "").split(/[^가-힣A-Za-z]+/)) {
      if (word.length >= 2 && !ROUTE_STOP_WORDS.has(word)) words.add(word)
    }
  }
  return [...words]
}

/**
 * 기사 문자 낱말과 같은 낱말이 들어간 그 거래처의 지난 경로("이천" ↔ "이천센터"처럼 한쪽이 다른 쪽에 들어가도 같다고 본다).
 * 많이 맞은 것 먼저, 같으면 자주 쓴 경로 먼저.
 */
export function matchRoutesByWords(history: HistoryRow[], clientId: string, words: string[], limit = 6): RouteOption[] {
  if (words.length === 0) return []
  const hits = (place: string) => {
    const placeWords = routeWords([place])
    return words.filter((w) => placeWords.some((p) => p.includes(w) || w.includes(p))).length
  }
  return clientRoutes(history, clientId, 200)
    .map((route, order) => {
      const origin = hits(route.origin)
      const destination = hits(route.destination)
      return { route, order, score: origin + destination + (origin > 0 && destination > 0 ? 10 : 0) }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((r) => r.route)
}
