/**
 * 월말 정산: 거래처 원장(거래처에 보내는 달별 배차 목록·합계)과 기사 입금 목록.
 *
 * - 원장 금액 = 배차 운임 전체(freight_amount)를 공급가액으로, 세액 = 공급가액/10, 합계 = 공급가액 + 세액.
 * - 기사 입금액 = 운임 − 수수료 (freight_amount − fee_amount).
 * - 장소는 원장 표기(ledger_place_names)로 바꿔 적는다. 표기가 없으면 배차에 적은 그대로.
 * - 물량(파렛)은 물량 칸("냉동14p")의 숫자 → 없으면 파렛수 칸.
 */

import { calcVatFromSupply } from "@/lib/money"

export type LedgerDispatch = {
  id: string
  dispatch_date: string
  client_id: string | null
  origin: string
  destination: string
  pallet_count: number | null
  cargo_note: string | null
  freight_amount: number | null
  fee_amount: number
  driver_name_snapshot: string | null
  driver_phone_snapshot: string | null
  plate_no_snapshot: string | null
  driver_paid_at: string | null
}

export type LedgerRow = {
  id: string
  date: string
  origin: string
  destination: string
  /** 배차에 적은 그대로 (표기 바꾸기 화면에서 씀) */
  rawOrigin: string
  rawDestination: string
  pallets: number | null
  supply: number
  tax: number
  total: number
}

export type LedgerTotals = { supply: number; tax: number; total: number }

/** "냉동14p" · "냉장 3 p" · "2파렛" · "16빠" → 숫자. 없으면 null */
export function palletsFromNote(note: string | null): number | null {
  if (!note) return null
  const m = note.match(/(\d+)\s*(?:p|P|파렛|팔레트|빠|plt)/)
  return m ? Number(m[1]) : null
}

export function placeKey(raw: string): string {
  return raw.trim().replace(/\s+/g, " ")
}

export function ledgerPlace(raw: string, names: ReadonlyMap<string, string>): string {
  const key = placeKey(raw)
  return names.get(key) ?? key
}

export function toLedgerRows(
  dispatches: readonly LedgerDispatch[],
  names: ReadonlyMap<string, string>
): LedgerRow[] {
  return [...dispatches]
    .sort((a, b) => a.dispatch_date.localeCompare(b.dispatch_date))
    .map((d) => {
      const supply = d.freight_amount ?? 0
      const { vatAmount, totalAmount } = calcVatFromSupply(supply, false)
      return {
        id: d.id,
        date: d.dispatch_date,
        origin: ledgerPlace(d.origin, names),
        destination: ledgerPlace(d.destination, names),
        rawOrigin: placeKey(d.origin),
        rawDestination: placeKey(d.destination),
        pallets: palletsFromNote(d.cargo_note) ?? d.pallet_count,
        supply,
        tax: vatAmount,
        total: totalAmount,
      }
    })
}

export function ledgerTotals(rows: readonly LedgerRow[]): LedgerTotals {
  return rows.reduce(
    (acc, r) => ({ supply: acc.supply + r.supply, tax: acc.tax + r.tax, total: acc.total + r.total }),
    { supply: 0, tax: 0, total: 0 }
  )
}

export type DriverPayout = {
  /** 기사 이름 + 차량번호 */
  key: string
  name: string
  plate: string | null
  phone: string | null
  dispatchIds: string[]
  count: number
  freight: number
  fee: number
  /** 입금할 돈 = 운임 − 수수료 */
  payout: number
  /** 모든 배차가 입금 체크됨 */
  paid: boolean
  /** 체크한 때 (가장 늦은 것) */
  paidAt: string | null
  /** 펼쳐 볼 배차 (날짜순) */
  items: { id: string; date: string; route: string; freight: number; fee: number }[]
}

/** 기사별로 묶는다 (같은 이름이라도 차량번호가 다르면 따로). 입금 안 한 기사가 먼저, 그다음 금액 큰 순 */
export function driverPayouts(dispatches: readonly LedgerDispatch[]): DriverPayout[] {
  const byKey = new Map<string, DriverPayout>()
  for (const d of dispatches) {
    const name = d.driver_name_snapshot?.trim() || "기사 미정"
    const plate = d.plate_no_snapshot?.trim() || null
    const key = `${name}|${plate ?? ""}`
    const freight = d.freight_amount ?? 0
    const fee = d.fee_amount ?? 0
    const cur =
      byKey.get(key) ??
      ({
        key,
        name,
        plate,
        phone: null,
        dispatchIds: [],
        count: 0,
        freight: 0,
        fee: 0,
        payout: 0,
        paid: true,
        paidAt: null,
        items: [],
      } satisfies DriverPayout)
    cur.phone = cur.phone ?? (d.driver_phone_snapshot?.trim() || null)
    cur.dispatchIds.push(d.id)
    cur.items.push({
      id: d.id,
      date: d.dispatch_date,
      route: `${placeKey(d.origin)} → ${placeKey(d.destination)}`,
      freight,
      fee,
    })
    cur.count += 1
    cur.freight += freight
    cur.fee += fee
    cur.payout += freight - fee
    if (!d.driver_paid_at) cur.paid = false
    else if (!cur.paidAt || d.driver_paid_at > cur.paidAt) cur.paidAt = d.driver_paid_at
    byKey.set(key, cur)
  }
  return [...byKey.values()]
    .map((p) => ({
      ...p,
      paidAt: p.paid ? p.paidAt : null,
      items: [...p.items].sort((a, b) => a.date.localeCompare(b.date)),
    }))
    .sort((a, b) => Number(a.paid) - Number(b.paid) || b.payout - a.payout || a.name.localeCompare(b.name, "ko"))
}

/** "2026-11" → "2611_조은푸드_마감원장_육대장.xlsx" (거래처 이름 첫 단어 _마감원장_ 나머지) */
export function ledgerFileName(month: string, clientName: string): string {
  const yymm = month.slice(2, 4) + month.slice(5, 7)
  const parts = clientName.trim().split(/\s+/)
  const body = parts.length >= 2 ? `${parts[0]}_마감원장_${parts.slice(1).join("_")}` : `${parts[0]}_마감원장`
  return `${yymm}_${body}.xlsx`.replace(/[\\/:*?"<>|]/g, "")
}

/** "2026-11" → "2026년 11월 1일 ~ 11월 30일" */
export function ledgerPeriodLabel(month: string): string {
  const [y, m] = month.split("-").map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${y}년 ${m}월 1일 ~ ${m}월 ${last}일`
}

/** "1218623226" → "121-86-23226" (10자리가 아니면 그대로) */
export function formatBizNo(bizNo: string | null): string {
  if (!bizNo) return ""
  const d = bizNo.replace(/\D/g, "")
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : bizNo
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

export function isMonth(value: string | null | undefined): value is string {
  return !!value && MONTH.test(value)
}

/**
 * 정산 화면을 처음 열 때 보여 줄 달: 25일부터는 이번 달(말일에 원장 보낼 준비),
 * 그 전에는 지난달(15일 기사 입금 때 보는 달).
 */
export function defaultSettlementMonth(today: string): string {
  const [y, m, d] = today.split("-").map(Number)
  if (d >= 25) return today.slice(0, 7)
  const prev = new Date(Date.UTC(y, m - 2, 1))
  return prev.toISOString().slice(0, 7)
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7)
}

export function isLastDayOfMonth(date: string): boolean {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate() === d
}
