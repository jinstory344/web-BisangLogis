import "server-only"

import type { SupabaseClient } from "@supabase/supabase-js"

import { getTodayInSeoul } from "@/lib/date"
import { INVOICE_PARTY_COLUMNS, type TaxInvoiceParty } from "@/lib/invoice-party"
import type { Database, SaleRow } from "@/lib/supabase/database.types"
import {
  buildTaxInvoiceItems,
  DEFAULT_TAX_INVOICE_START_DATE,
  saleTaxBadge,
  type TaxInvoiceItem,
  type SaleTaxBadges,
  type TaxClient,
  type TaxSale,
} from "@/lib/tax-invoice"

type Db = SupabaseClient<Database>

export const TAX_SALE_COLUMNS =
  "id, sale_date, origin, destination, supply_amount, vat_amount, total_amount, payment_method, client_id, billing_entity_name, source_minor, tax_invoice_issued_at, tax_invoice_notified_at, tax_invoice_reminded_at"

export const TAX_CLIENT_COLUMNS =
  "id, name, biz_no, ceo_name, address, biz_type, biz_item, contact_email, invoice_mode"

/** 계산서 도우미 시작일 (settings 1행). 못 읽으면 기본값 */
export async function getTaxInvoiceStartDate(supabase: Db): Promise<string> {
  const { data } = await supabase
    .from("settings")
    .select("tax_invoice_start_date")
    .is("deleted_at", null)
    .order("created_at")
    .limit(1)
    .maybeSingle()
  return data?.tax_invoice_start_date ?? DEFAULT_TAX_INVOICE_START_DATE
}

/** 거래처들 (id로) — 지운 거래처도 매출이 가리키면 그대로 쓴다 */
export async function getTaxClients(supabase: Db, ids: string[]): Promise<TaxClient[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  const { data, error } = await supabase.from("clients").select(TAX_CLIENT_COLUMNS).in("id", unique)
  if (error) throw new Error(`거래처를 못 읽었어요: ${error.message}`)
  return data
}

/** 살아 있는 청구처 사업자 정보 전부 (이름 대조용) */
export async function getInvoiceParties(supabase: Db): Promise<TaxInvoiceParty[]> {
  const { data, error } = await supabase
    .from("invoice_parties")
    .select(INVOICE_PARTY_COLUMNS)
    .is("deleted_at", null)
    .order("name")
  if (error) throw new Error(`청구처 사업자 정보를 못 읽었어요: ${error.message}`)
  return data
}

/** 이름 대조용 살아 있는 거래처 전부 */
async function getNameClients(supabase: Db): Promise<TaxClient[]> {
  const { data, error } = await supabase.from("clients").select(TAX_CLIENT_COLUMNS).is("deleted_at", null)
  if (error) throw new Error(`거래처를 못 읽었어요: ${error.message}`)
  return data
}

export type TaxInvoiceData = {
  startDate: string
  sales: TaxSale[]
  clients: TaxClient[]
  /** 거래처 연결 없는 매출이 있을 때만 채운다 (받을 곳 찾기용) */
  parties: TaxInvoiceParty[]
  nameClients: TaxClient[]
}

/** 불러온 데이터 → 계산서 목록 */
export function taxItemsFromData(data: TaxInvoiceData, today: string): TaxInvoiceItem[] {
  return buildTaxInvoiceItems(data.sales, data.clients, {
    startDate: data.startDate,
    today,
    parties: data.parties,
    nameClients: data.nameClients,
  })
}

/**
 * 계산서 도우미 대상 후보: 시작일 이후(포함) 세금계산서 매출 전부 + 그 거래처들
 * (+ 거래처 없는 매출이 있으면 청구처 사업자 정보·이름 대조용 거래처).
 * (거래처 발행 방식·받을 곳·상태 판정은 buildTaxInvoiceItems가 한다)
 */
export async function loadTaxInvoiceData(
  supabase: Db,
  filter: { clientId?: string; from?: string; to?: string; saleIds?: string[] } = {}
): Promise<TaxInvoiceData> {
  const startDate = await getTaxInvoiceStartDate(supabase)
  const sales: TaxSale[] = []
  const PAGE = 1000
  for (let offset = 0; ; offset += PAGE) {
    let query = supabase
      .from("sales")
      .select(TAX_SALE_COLUMNS)
      .is("deleted_at", null)
      .eq("payment_method", "TAX_INVOICE")
      .gte("sale_date", filter.from && filter.from > startDate ? filter.from : startDate)
    if (filter.to) query = query.lte("sale_date", filter.to)
    if (filter.clientId) query = query.eq("client_id", filter.clientId)
    if (filter.saleIds) query = query.in("id", filter.saleIds)
    const { data, error } = await query.order("sale_date").order("id").range(offset, offset + PAGE - 1)
    if (error) throw new Error(`매출을 못 읽었어요: ${error.message}`)
    sales.push(...data)
    if (data.length < PAGE) break
  }
  const needsParty = sales.some((s) => !s.client_id)
  const [clients, parties, nameClients] = await Promise.all([
    getTaxClients(
      supabase,
      sales.map((s) => s.client_id).filter((id): id is string => !!id)
    ),
    needsParty ? getInvoiceParties(supabase) : Promise.resolve([]),
    needsParty ? getNameClients(supabase) : Promise.resolve([]),
  ])
  return { startDate, sales, clients, parties, nameClients }
}

/**
 * 매출 목록 줄의 작은 계산서 표시(계산서 대기·예정·발행함). 세금계산서 매출만 본다.
 * 못 읽으면 표시 없이(빈 값) — 목록은 그대로 보여야 한다.
 */
export async function getSaleTaxBadges(
  supabase: Db,
  sales: Pick<SaleRow, "id" | "sale_date" | "payment_method" | "client_id" | "tax_invoice_issued_at">[]
): Promise<SaleTaxBadges> {
  const targets = sales.filter((s) => s.payment_method === "TAX_INVOICE")
  if (targets.length === 0) return {}
  try {
    const [startDate, clients] = await Promise.all([
      getTaxInvoiceStartDate(supabase),
      getTaxClients(supabase, targets.map((s) => s.client_id).filter((id): id is string => !!id)),
    ])
    const byId = new Map(clients.map((c) => [c.id, c]))
    const today = getTodayInSeoul()
    const badges: SaleTaxBadges = {}
    for (const sale of targets) {
      const badge = saleTaxBadge(sale, sale.client_id ? byId.get(sale.client_id) : null, { startDate, today })
      if (badge) badges[sale.id] = badge
    }
    return badges
  } catch (error) {
    console.error("sale tax badges failed", error)
    return {}
  }
}
