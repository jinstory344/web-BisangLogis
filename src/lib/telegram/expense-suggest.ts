/**
 * 지출 버튼 등록에 띄울 후보(순수 함수 — 테스트 가능).
 * 항목·세부 항목은 많이 쓴 순, 금액은 그 세부 항목의 최근 금액, 카드는 그 세부 항목에 최근 쓴 카드.
 */
import { parseTypedAmount } from "@/lib/telegram/dispatch-suggest"
import { splitLiters } from "@/lib/telegram/parse-expense"

export type ExpenseHistoryRow = {
  expense_date: string
  category_major: string
  category_minor: string
  amount: number
  card_name: string | null
  installment_no: number | null
  installment_months: number | null
}

export type CategoryOption = { major: string; minor: string }

/** 할부 개월 수 범위 (앱·봇 글 입력과 같다) */
export const MIN_MONTHS = 2
export const MAX_MONTHS = 12

/** 분류 목록을 많이 쓴 순으로: 대분류 순서와 대분류마다 세부 항목 순서 (같으면 분류 목록 순서) */
export function rankCategories(
  categories: CategoryOption[],
  history: ExpenseHistoryRow[]
): { major: string; minors: string[] }[] {
  const count = new Map<string, number>()
  for (const row of history) {
    count.set(row.category_major, (count.get(row.category_major) ?? 0) + 1)
    const k = `${row.category_major}›${row.category_minor}`
    count.set(k, (count.get(k) ?? 0) + 1)
  }
  const majors: string[] = []
  for (const c of categories) if (!majors.includes(c.major)) majors.push(c.major)
  const byCount = (key: (v: string) => string) => (a: string, b: string) =>
    (count.get(key(b)) ?? 0) - (count.get(key(a)) ?? 0)
  return [...majors].sort(byCount((m) => m)).map((major) => ({
    major,
    minors: categories
      .filter((c) => c.major === major)
      .map((c) => c.minor)
      .sort(byCount((minor) => `${major}›${minor}`)),
  }))
}

/**
 * 첫 화면 세부 항목(주유비·요소수·식비…): 전체에서 많이 쓴 순으로 limit개.
 * 안 쓴 항목은 빼고, 쓴 게 하나도 없으면 분류 목록 앞쪽.
 */
export function topMinors(categories: CategoryOption[], history: ExpenseHistoryRow[], limit = 9): CategoryOption[] {
  const count = new Map<string, number>()
  for (const row of history) {
    const k = `${row.category_major}›${row.category_minor}`
    count.set(k, (count.get(k) ?? 0) + 1)
  }
  const key = (c: CategoryOption) => `${c.major}›${c.minor}`
  const used = categories.filter((c) => (count.get(key(c)) ?? 0) > 0)
  const list = used.length > 0 ? used : categories
  return [...list].sort((a, b) => (count.get(key(b)) ?? 0) - (count.get(key(a)) ?? 0)).slice(0, limit)
}

/** 할부 회차 줄은 한 건으로 — 1회차(또는 일시불)만 */
function firstParts(history: ExpenseHistoryRow[]): ExpenseHistoryRow[] {
  return history.filter((r) => (r.installment_no ?? 1) === 1)
}

/** 그 세부 항목의 최근 금액(총액), 겹치지 않게 최근 것부터 */
export function recentAmounts(history: ExpenseHistoryRow[], major: string, minor: string, limit = 6): number[] {
  const amounts: number[] = []
  for (const row of firstParts(history)) {
    if (row.category_major !== major || row.category_minor !== minor) continue
    const total = row.installment_months && row.installment_months >= MIN_MONTHS ? null : row.amount
    if (total === null || amounts.includes(total)) continue
    amounts.push(total)
    if (amounts.length >= limit) break
  }
  return amounts
}

/** 기본 카드: 그 세부 항목에 가장 최근 쓴 카드 → 전체에서 많이 쓴 카드 → 카드 목록 첫 번째 */
export function defaultCard(
  history: ExpenseHistoryRow[],
  cards: string[],
  major: string,
  minor: string
): string | null {
  const known = (name: string | null): name is string => name !== null && cards.includes(name)
  const recent = history.find((r) => r.category_major === major && r.category_minor === minor && known(r.card_name))
  if (recent) return recent.card_name
  const count = new Map<string, number>()
  for (const r of history) if (known(r.card_name)) count.set(r.card_name, (count.get(r.card_name) ?? 0) + 1)
  const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0]
  return top?.[0] ?? cards[0] ?? null
}

/** 카드 버튼 순서: 많이 쓴 순(같으면 카드 목록 순서) */
export function rankCards(history: ExpenseHistoryRow[], cards: string[]): string[] {
  const count = new Map<string, number>()
  for (const r of firstParts(history)) if (r.card_name) count.set(r.card_name, (count.get(r.card_name) ?? 0) + 1)
  return [...cards].sort((a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0))
}

/**
 * 금액 글: "8" → 8만, "8.5" → 8만5천, "15000", "8만". 주유비·요소수는 "8,50"처럼 쉼표 뒤가 리터.
 * 못 읽으면 null.
 */
export function parseAmountWithLiters(text: string): { amount: number; liters: number | null } | null {
  const trimmed = text.trim()
  // "80,000"처럼 천 단위 쉼표뿐이면 리터 없음
  if (/^\d{1,3}(?:,\d{3})+원?$/.test(trimmed)) {
    const amount = parseTypedAmount(trimmed)
    return amount ? { amount, liters: null } : null
  }
  const { line, liters } = splitLiters(trimmed)
  const amount = parseTypedAmount(line.trim())
  return amount ? { amount, liters } : null
}

/** 할부 개월 수 글: "6", "6개월", "할부 6" → 6 (2~12). 아니면 null */
export function parseMonthsText(text: string): number | null {
  const match = text.replace(/\s/g, "").match(/^(?:할부)?(\d{1,2})(?:개월)?(?:할부)?$/)
  if (!match) return null
  const months = Number(match[1])
  return months >= MIN_MONTHS && months <= MAX_MONTHS ? months : null
}
