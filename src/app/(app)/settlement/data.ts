import "server-only"

import type { SupabaseClient } from "@supabase/supabase-js"

import { fetchAllRows } from "@/app/(app)/ledger-data"
import {
  driverPayouts,
  formatBizNo,
  ledgerTotals,
  toLedgerRows,
  type DriverPayout,
  type LedgerDispatch,
  type LedgerRow,
  type LedgerTotals,
} from "@/lib/client-ledger"
import { getMonthRange } from "@/lib/date"
import type { Database } from "@/lib/supabase/database.types"

type Supabase = SupabaseClient<Database>

export type ClientLedger = {
  clientId: string
  /** 앱의 거래처 이름 (조은푸드 육대장) */
  name: string
  /** 원장에 쓰는 상호 (주식회사 육대장) */
  ledgerName: string
  bizNo: string
  rows: LedgerRow[]
  totals: LedgerTotals
}

export type Settlement = {
  month: string
  ledgers: ClientLedger[]
  drivers: DriverPayout[]
}

const DISPATCH_COLUMNS =
  "id, dispatch_date, client_id, origin, destination, pallet_count, cargo_note, freight_amount, fee_amount, driver_name_snapshot, driver_phone_snapshot, plate_no_snapshot, driver_paid_at"

/**
 * 한 달 정산: 매달 원장 보내는 거래처(clients.monthly_ledger)마다 원장 1장 + 그 거래처들 배차 전체의 기사 입금 목록.
 * clientIds를 주면 그 거래처만(원장 엑셀 한 장 만들 때).
 */
export async function loadSettlement(supabase: Supabase, month: string, clientIds?: string[]): Promise<Settlement> {
  let clientQuery = supabase
    .from("clients")
    .select("id, name, ledger_name, biz_no")
    .is("deleted_at", null)
    .order("name")
  clientQuery = clientIds ? clientQuery.in("id", clientIds) : clientQuery.eq("monthly_ledger", true)
  const [{ data: clients, error: clientError }, { data: places, error: placeError }] = await Promise.all([
    clientQuery,
    supabase.from("ledger_place_names").select("raw, display"),
  ])
  if (clientError) throw new Error(clientError.message)
  if (placeError) throw new Error(placeError.message)
  if (!clients || clients.length === 0) return { month, ledgers: [], drivers: [] }

  const { from, to } = getMonthRange(`${month}-01`)
  const dispatches = await fetchAllRows<LedgerDispatch>((a, b) =>
    supabase
      .from("dispatches")
      .select(DISPATCH_COLUMNS)
      .in(
        "client_id",
        clients.map((c) => c.id)
      )
      .is("deleted_at", null)
      .gte("dispatch_date", from)
      .lte("dispatch_date", to)
      .order("dispatch_date")
      .order("created_at")
      .range(a, b)
  )

  const names = new Map((places ?? []).map((p) => [p.raw, p.display]))
  const ledgers = clients.map((c) => {
    const rows = toLedgerRows(
      dispatches.filter((d) => d.client_id === c.id),
      names
    )
    return {
      clientId: c.id,
      name: c.name,
      ledgerName: c.ledger_name?.trim() || c.name,
      bizNo: formatBizNo(c.biz_no),
      rows,
      totals: ledgerTotals(rows),
    }
  })
  return { month, ledgers, drivers: driverPayouts(dispatches) }
}
