/**
 * 매출 버튼 등록에 띄울 후보를 지난 매출 기록으로 만든다(순수 함수 — 테스트 가능).
 * 거래처 매출은 거래처마다, 외부 오더(지인·카카오톡·24시 등)는 출처마다 묶어서
 * 배차 버튼과 같은 함수(상차지·하차지·금액·담당자)를 그대로 쓴다.
 */
import type { PaymentMethod } from "@/lib/supabase/database.types"
import type { HistoryRow } from "@/lib/telegram/dispatch-suggest"

export type SaleHistoryRow = {
  sale_date: string
  client_id: string | null
  source_major: string | null
  source_sub: string | null
  source_minor: string | null
  origin: string
  destination: string
  supply_amount: number
  payment_method: PaymentMethod
  billing_entity_name: string | null
  contact_name: string | null
  order_contact_phone: string | null
}

export type SaleSource = { major: string; sub: string | null }

/** 거래처 매출의 출처 대분류 */
export const CLIENT_SOURCE = "거래처"

/** 묶음 열쇠: 거래처면 "c:거래처id", 외부 오더면 "s:대분류|하위분류" */
export function saleGroupKey(row: Pick<SaleHistoryRow, "client_id" | "source_major" | "source_sub">): string {
  if (row.client_id) return `c:${row.client_id}`
  return `s:${row.source_major ?? ""}|${row.source_sub ?? ""}`
}

export function sourceKey(source: SaleSource): string {
  return `s:${source.major}|${source.sub ?? ""}`
}

/** 배차 버튼 함수에 넣을 모양으로 (client_id 자리에 묶음 열쇠, 운임 자리에 공급가) */
export function asHistory(rows: SaleHistoryRow[]): HistoryRow[] {
  return rows.map((r) => ({
    client_id: saleGroupKey(r),
    dispatch_date: r.sale_date,
    origin: r.origin,
    destination: r.destination,
    freight_amount: r.supply_amount,
    fee_amount: 0,
    contact_name: r.contact_name,
    contact_phone: r.client_id ? r.order_contact_phone : null,
  }))
}

/** 첫 화면: 매출 많이 낸 거래처 순 / 외부 출처(대분류·하위분류) 순 — 같으면 더 최근 */
export function rankSaleStarts(
  history: SaleHistoryRow[],
  clientLimit = 8,
  sourceLimit = 8
): { clientIds: string[]; sources: SaleSource[] } {
  const clients = new Map<string, { count: number; last: string }>()
  const sources = new Map<string, { source: SaleSource; count: number; last: string }>()
  for (const row of history) {
    if (row.client_id) {
      const s = clients.get(row.client_id) ?? { count: 0, last: "" }
      s.count += 1
      if (row.sale_date > s.last) s.last = row.sale_date
      clients.set(row.client_id, s)
    } else if (row.source_major && row.source_major !== CLIENT_SOURCE) {
      const source = { major: row.source_major, sub: row.source_sub }
      const k = sourceKey(source)
      const s = sources.get(k) ?? { source, count: 0, last: "" }
      s.count += 1
      if (row.sale_date > s.last) s.last = row.sale_date
      sources.set(k, s)
    }
  }
  const order = <T extends { count: number; last: string }>(a: T, b: T) =>
    b.count - a.count || b.last.localeCompare(a.last)
  return {
    clientIds: [...clients.entries()]
      .sort((a, b) => order(a[1], b[1]))
      .slice(0, clientLimit)
      .map(([id]) => id),
    sources: [...sources.values()]
      .sort(order)
      .slice(0, sourceLimit)
      .map((s) => s.source),
  }
}

export function sourceLabel(source: SaleSource): string {
  return source.sub ? `${source.major}·${source.sub}` : source.major
}

export type Orderer = { name: string; phone: string | null; billing: string | null }

/** 그 출처의 오더자 후보: 자주 받은 순(같으면 최근), 번호·청구처는 가장 최근 값 */
export function rankOrderers(history: SaleHistoryRow[], source: SaleSource, limit = 9): Orderer[] {
  const key = sourceKey(source)
  const map = new Map<string, Orderer & { count: number; first: number }>()
  history.forEach((row, index) => {
    if (row.client_id || saleGroupKey(row) !== key || !row.source_minor) return
    const found = map.get(row.source_minor)
    if (found) {
      found.count += 1
      found.phone ??= row.order_contact_phone
      found.billing ??= row.billing_entity_name
      return
    }
    map.set(row.source_minor, {
      name: row.source_minor,
      phone: row.order_contact_phone,
      billing: row.billing_entity_name,
      count: 1,
      first: index,
    })
  })
  return [...map.values()]
    .sort((a, b) => b.count - a.count || a.first - b.first)
    .slice(0, limit)
    .map(({ name, phone, billing }) => ({ name, phone, billing }))
}

/** 그 묶음(거래처·출처)의 가장 최근 지불 방법, 없으면 세금계산서 */
export function lastPayment(history: SaleHistoryRow[], groupKey: string): PaymentMethod {
  return history.find((r) => saleGroupKey(r) === groupKey)?.payment_method ?? "TAX_INVOICE"
}

/** 외부 오더의 청구처(계산서 받을 상호): 같은 오더자의 가장 최근 값 */
export function lastBilling(history: SaleHistoryRow[], source: SaleSource, orderer: string | null): string | null {
  if (!orderer) return null
  const key = sourceKey(source)
  return (
    history.find((r) => !r.client_id && saleGroupKey(r) === key && r.source_minor === orderer && r.billing_entity_name)
      ?.billing_entity_name ?? null
  )
}

/** 사장님 차량인지(메모 "내 차량정보"의 차량번호와 뒤 7자리 비교: "서울86바7754" = "86바7754") */
export function isMyPlate(plate: string, myPlate: string | null): boolean {
  if (!myPlate) return false
  const tail = (v: string) => v.replace(/\s/g, "").slice(-7)
  return tail(plate) === tail(myPlate)
}
