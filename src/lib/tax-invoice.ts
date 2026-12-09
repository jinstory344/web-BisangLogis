/**
 * 세금계산서 반자동 발행 도우미 — 순수 함수 모음 (설계: _workspace/tax_helper_spec.md).
 *
 * 앱은 손택스에 넣을 값을 정리해 보여 주고, 사용자가 손택스에서 직접 발행한 뒤 [발행함]으로 표시한다.
 * - 대상: 지불방법이 세금계산서이고, 시작일 이후(포함)이고, 거래처 발행 방식이 "발행 안 함"이 아닌 매출
 * - 건별(PER_SALE): 매출 한 건 = 계산서 한 장. 작성일자 = 매출일
 * - 월 합산(MONTHLY): (거래처, 연월) 묶음 = 계산서 한 장. 작성일자 = 그달 말일
 * - 거래처가 연결 안 된 매출(청구처 이름만)은 항상 건별. 받을 곳은 resolveTaxRecipient로 정한다
 *   (청구처 사업자 정보 → 같은 이름 거래처 → "사업자 정보 입력 필요" / 이름이 비면 "청구처 입력 필요")
 * 금액은 매출에 저장된 공급가액·세액·합계를 그대로 쓴다(PRD 4.3, 다시 계산하지 않는다).
 */
import { formatBizNo, normalizeBizNo } from "@/lib/biz-no"
import { getTaxInfoStatus, TAX_INFO_REQUIRED_FIELDS, type TaxInfoField } from "@/lib/client-tax-info"
import { addDaysToDate, getMonthRange } from "@/lib/date"
import { invoicePartyKey, type TaxInvoiceParty, type TaxPartyInfo } from "@/lib/invoice-party"
import type { ClientInvoiceMode, ClientRow, SaleRow } from "@/lib/supabase/database.types"

/** 계산서 도우미 시작일 기본값 (settings 표에 값이 없을 때) */
export const DEFAULT_TAX_INVOICE_START_DATE = "2026-12-01"

/** 대기 = 지금 발행할 것 / 예정 = 아직 날이 안 됨 / 발행함 = 손택스로 낸 것 */
export type TaxInvoiceStatus = "PENDING" | "SCHEDULED" | "ISSUED"

/** 매출 목록 줄에 붙는 작은 표시 */
export const TAX_INVOICE_BADGE_LABELS: Record<TaxInvoiceStatus, string> = {
  PENDING: "계산서 대기",
  SCHEDULED: "예정",
  ISSUED: "발행함",
}

export const CLIENT_INVOICE_MODE_OPTIONS: { value: ClientInvoiceMode; label: string; hint: string }[] = [
  { value: "PER_SALE", label: "건별", hint: "매출마다 한 장씩 (매출일자로)" },
  { value: "MONTHLY", label: "월 합산", hint: "한 달 매출을 모아 말일자로 한 장" },
  { value: "NONE", label: "발행 안 함", hint: "계산서 알림·목록에 안 나와요" },
]

export const CLIENT_INVOICE_MODE_LABELS: Record<ClientInvoiceMode, string> = {
  PER_SALE: "건별",
  MONTHLY: "월 합산",
  NONE: "발행 안 함",
}

export type TaxSale = Pick<
  SaleRow,
  | "id"
  | "sale_date"
  | "origin"
  | "destination"
  | "supply_amount"
  | "vat_amount"
  | "total_amount"
  | "payment_method"
  | "client_id"
  | "billing_entity_name"
  | "source_minor"
  | "tax_invoice_issued_at"
  | "tax_invoice_notified_at"
  | "tax_invoice_reminded_at"
>

export type TaxClient = Pick<
  ClientRow,
  "id" | "name" | "biz_no" | "ceo_name" | "address" | "biz_type" | "biz_item" | "contact_email" | "invoice_mode"
>

/**
 * 계산서 받을 곳(발행 상대):
 * - CLIENT: 매출에 연결된 거래처
 * - PARTY: 청구처 이름으로 찾은 청구처 사업자 정보(invoice_parties)
 * - CLIENT_NAME: 청구처 이름이 거래처 이름과 같아서 그 거래처 정보를 씀
 * - NEED_INFO: 청구처 이름은 있는데 사업자 정보가 없음 → 계산서 화면에서 붙여 넣기
 * - NEED_NAME: 청구처 이름부터 비어 있음
 */
export type TaxRecipient =
  | { kind: "CLIENT"; info: TaxPartyInfo; client: TaxClient }
  | { kind: "PARTY"; info: TaxPartyInfo; party: TaxInvoiceParty; billingName: string }
  | { kind: "CLIENT_NAME"; info: TaxPartyInfo; client: TaxClient; billingName: string }
  | { kind: "NEED_INFO"; info: null; billingName: string }
  | { kind: "NEED_NAME"; info: null }

export type TaxRecipientLookup = {
  clientById: Map<string, TaxClient>
  partyByKey: Map<string, TaxInvoiceParty>
  /** 정규화 이름 → 거래처 (같은 이름이 둘 이상이면 넣지 않는다) */
  clientByKey: Map<string, TaxClient>
}

/**
 * @param clients 매출에 연결된 거래처들(지운 거래처 포함 가능)
 * @param parties 살아 있는 청구처 사업자 정보
 * @param nameClients 이름 대조용 살아 있는 거래처들
 */
export function buildRecipientLookup(
  clients: TaxClient[],
  parties: TaxInvoiceParty[] = [],
  nameClients: TaxClient[] = []
): TaxRecipientLookup {
  const partyByKey = new Map<string, TaxInvoiceParty>()
  for (const party of parties) {
    const key = invoicePartyKey(party.name)
    if (key && !partyByKey.has(key)) partyByKey.set(key, party)
  }
  const clientByKey = new Map<string, TaxClient>()
  const duplicated = new Set<string>()
  for (const client of nameClients) {
    const key = invoicePartyKey(client.name)
    if (!key || duplicated.has(key)) continue
    const existing = clientByKey.get(key)
    if (existing && existing.id !== client.id) {
      clientByKey.delete(key)
      duplicated.add(key)
      continue
    }
    clientByKey.set(key, client)
  }
  return { clientById: new Map(clients.map((c) => [c.id, c])), partyByKey, clientByKey }
}

function clientInfo(client: TaxClient): TaxPartyInfo {
  return {
    name: client.name,
    biz_no: client.biz_no,
    ceo_name: client.ceo_name,
    address: client.address,
    biz_type: client.biz_type,
    biz_item: client.biz_item,
    contact_email: client.contact_email,
  }
}

/** 받을 곳 정하기: 거래처 → 청구처 사업자 정보 → 같은 이름 거래처 → 입력 필요 */
export function resolveTaxRecipient(
  sale: Pick<TaxSale, "client_id" | "billing_entity_name">,
  lookup: TaxRecipientLookup
): TaxRecipient {
  const linked = sale.client_id ? lookup.clientById.get(sale.client_id) : undefined
  if (linked) return { kind: "CLIENT", info: clientInfo(linked), client: linked }

  const billingName = sale.billing_entity_name?.trim() ?? ""
  const key = invoicePartyKey(billingName)
  if (!key) return { kind: "NEED_NAME", info: null }

  const party = lookup.partyByKey.get(key)
  if (party) {
    return {
      kind: "PARTY",
      info: {
        name: party.name,
        biz_no: party.biz_no,
        ceo_name: party.ceo_name,
        address: party.address,
        biz_type: party.biz_type,
        biz_item: party.biz_item,
        contact_email: party.contact_email,
      },
      party,
      billingName,
    }
  }
  const byName = lookup.clientByKey.get(key)
  if (byName) return { kind: "CLIENT_NAME", info: clientInfo(byName), client: byName, billingName }
  return { kind: "NEED_INFO", info: null, billingName }
}

/** 받을 곳이 모자란 이유 한 마디 (목록·알림용). 다 있으면 null */
export function taxRecipientNeed(item: Pick<TaxInvoiceItem, "recipient" | "missingFields">): string | null {
  if (item.recipient.kind === "NEED_NAME") return "청구처 입력 필요"
  if (item.recipient.kind === "NEED_INFO") return "사업자 정보 입력 필요"
  if (item.missingFields.length > 0) return "사업자 정보 빈 칸"
  return null
}

/** 계산서 한 장 (건별이면 매출 1건, 월 합산이면 묶음) */
export type TaxInvoiceItem = {
  /** 화면 주소·묶기에 쓰는 열쇠: "s-<매출id>" / "m-<거래처id>-<YYYY-MM>" */
  key: string
  kind: "SALE" | "MONTHLY"
  status: TaxInvoiceStatus
  sales: TaxSale[]
  saleIds: string[]
  /** 매출에 연결된 거래처 (월 합산 묶음·버튼 열쇠용). 청구처 매출은 null */
  client: TaxClient | null
  /** 계산서 받을 곳과 그 사업자 정보 */
  recipient: TaxRecipient
  /** 받는 곳 이름 (거래처·청구처 이름, 청구처가 비면 오더자 이름) */
  partyName: string
  /** 작성일자 (건별 = 매출일, 월 합산 = 그달 말일) */
  writeDate: string
  /** 월 합산의 연월 (YYYY-MM), 건별은 null */
  month: string | null
  itemName: string
  supplyAmount: number
  vatAmount: number
  totalAmount: number
  /** 발행함 표시 시각(묶음이면 가장 늦은 시각). 발행 전이면 null */
  issuedAt: string | null
  /** 손택스에 넣을 필수 사업자 정보 중 빈 칸 (받을 곳 정보가 아예 없으면 전부) */
  missingFields: TaxInfoField[]
}

export function saleTaxKey(saleId: string): string {
  return `s-${saleId}`
}

export function monthlyTaxKey(clientId: string, month: string): string {
  return `m-${clientId}-${month}`
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"

export type ParsedTaxKey =
  | { kind: "SALE"; saleId: string }
  | { kind: "MONTHLY"; clientId: string; month: string }

/** "s-<uuid>" / "m-<uuid>-<YYYY-MM>" 풀기. 모양이 틀리면 null */
export function parseTaxKey(key: string): ParsedTaxKey | null {
  const sale = key.match(new RegExp(`^s-(${UUID})$`, "i"))
  if (sale) return { kind: "SALE", saleId: sale[1].toLowerCase() }
  const monthly = key.match(new RegExp(`^m-(${UUID})-(\\d{4}-(?:0[1-9]|1[0-2]))$`, "i"))
  if (monthly) return { kind: "MONTHLY", clientId: monthly[1].toLowerCase(), month: monthly[2] }
  return null
}

/** 매출이 계산서 도우미 대상인지 (지불방법·시작일·거래처 발행 방식) */
export function isTaxInvoiceTarget(
  sale: Pick<TaxSale, "payment_method" | "sale_date">,
  mode: ClientInvoiceMode,
  startDate: string
): boolean {
  return sale.payment_method === "TAX_INVOICE" && sale.sale_date >= startDate && mode !== "NONE"
}

/** 거래처가 없으면 건별 */
export function invoiceModeOf(client: Pick<TaxClient, "invoice_mode"> | null | undefined): ClientInvoiceMode {
  return client?.invoice_mode ?? "PER_SALE"
}

/** 건별 상태: 발행함 / 예정(매출일이 오늘 뒤) / 대기 */
export function perSaleStatus(
  sale: Pick<TaxSale, "sale_date" | "tax_invoice_issued_at">,
  today: string
): TaxInvoiceStatus {
  if (sale.tax_invoice_issued_at) return "ISSUED"
  return sale.sale_date > today ? "SCHEDULED" : "PENDING"
}

/** 월 합산 상태: 모두 발행됨이면 발행함, 말일 전이면 예정, 말일부터 대기(말일 저녁 알림 → 작성일자 말일로 발행) */
export function monthlyStatus(
  sales: Pick<TaxSale, "tax_invoice_issued_at">[],
  month: string,
  today: string
): TaxInvoiceStatus {
  if (sales.length > 0 && sales.every((s) => s.tax_invoice_issued_at)) return "ISSUED"
  const { to } = getMonthRange(`${month}-01`)
  return today >= to ? "PENDING" : "SCHEDULED"
}

/** 품목: 운송료(출발→도착), 출발·도착이 없으면 운송료 */
export function saleItemName(sale: Pick<TaxSale, "origin" | "destination">): string {
  const origin = sale.origin?.trim() ?? ""
  const destination = sale.destination?.trim() ?? ""
  if (!origin && !destination) return "운송료"
  if (!origin || !destination) return `운송료(${origin || destination})`
  return `운송료(${origin}→${destination})`
}

/** 월 합산 품목: 운송료(12월 18건) */
export function monthlyItemName(month: string, count: number): string {
  return `운송료(${Number(month.slice(5, 7))}월 ${count}건)`
}

function missingOf(info: TaxPartyInfo | null): TaxInfoField[] {
  if (!info) return [...TAX_INFO_REQUIRED_FIELDS]
  if (getTaxInfoStatus(info).level === "complete") return []
  return TAX_INFO_REQUIRED_FIELDS.filter((field) => (info[field]?.trim() ?? "") === "")
}

const NO_PARTY_NAME = "청구처 없음"

function partyNameOf(sale: Pick<TaxSale, "source_minor">, recipient: TaxRecipient): string {
  if (recipient.info) return recipient.info.name
  if (recipient.kind === "NEED_INFO") return recipient.billingName
  return sale.source_minor?.trim() || NO_PARTY_NAME
}

function latest(values: (string | null)[]): string | null {
  return values.reduce<string | null>((max, v) => (v && (!max || v > max) ? v : max), null)
}

/**
 * 매출·거래처로 계산서 목록을 만든다. 대상이 아닌 매출은 빠진다.
 * 월 합산 묶음은 (거래처, 연월) 단위 — 조은푸드처럼 거래처가 둘이면 묶음도 둘.
 */
export function buildTaxInvoiceItems(
  sales: TaxSale[],
  clients: TaxClient[],
  options: { startDate: string; today: string; parties?: TaxInvoiceParty[]; nameClients?: TaxClient[] }
): TaxInvoiceItem[] {
  const lookup = buildRecipientLookup(clients, options.parties, options.nameClients)
  const clientById = lookup.clientById
  const items: TaxInvoiceItem[] = []
  const groups = new Map<string, { client: TaxClient; month: string; sales: TaxSale[] }>()

  for (const sale of sales) {
    const client = sale.client_id ? (clientById.get(sale.client_id) ?? null) : null
    const mode = invoiceModeOf(client)
    if (!isTaxInvoiceTarget(sale, mode, options.startDate)) continue

    if (mode === "MONTHLY" && client) {
      const month = sale.sale_date.slice(0, 7)
      const key = monthlyTaxKey(client.id, month)
      const group = groups.get(key) ?? { client, month, sales: [] }
      group.sales.push(sale)
      groups.set(key, group)
      continue
    }

    const recipient = resolveTaxRecipient(sale, lookup)
    items.push({
      key: saleTaxKey(sale.id),
      kind: "SALE",
      status: perSaleStatus(sale, options.today),
      sales: [sale],
      saleIds: [sale.id],
      client,
      recipient,
      partyName: partyNameOf(sale, recipient),
      writeDate: sale.sale_date,
      month: null,
      itemName: saleItemName(sale),
      supplyAmount: sale.supply_amount,
      vatAmount: sale.vat_amount,
      totalAmount: sale.total_amount,
      issuedAt: sale.tax_invoice_issued_at,
      missingFields: missingOf(recipient.info),
    })
  }

  for (const [key, group] of groups) {
    const sorted = [...group.sales].sort((a, b) => a.sale_date.localeCompare(b.sale_date) || a.id.localeCompare(b.id))
    const status = monthlyStatus(sorted, group.month, options.today)
    items.push({
      key,
      kind: "MONTHLY",
      status,
      sales: sorted,
      saleIds: sorted.map((s) => s.id),
      client: group.client,
      recipient: { kind: "CLIENT", info: clientInfo(group.client), client: group.client },
      partyName: group.client.name,
      writeDate: getMonthRange(`${group.month}-01`).to,
      month: group.month,
      itemName: monthlyItemName(group.month, sorted.length),
      supplyAmount: sorted.reduce((sum, s) => sum + s.supply_amount, 0),
      vatAmount: sorted.reduce((sum, s) => sum + s.vat_amount, 0),
      totalAmount: sorted.reduce((sum, s) => sum + s.total_amount, 0),
      issuedAt: status === "ISSUED" ? latest(sorted.map((s) => s.tax_invoice_issued_at)) : null,
      missingFields: missingOf(clientInfo(group.client)),
    })
  }

  return items
}

export type TaxInvoiceTab = "pending" | "scheduled" | "issued"

export const TAX_INVOICE_TABS: { value: TaxInvoiceTab; label: string; status: TaxInvoiceStatus }[] = [
  { value: "pending", label: "발행할 것", status: "PENDING" },
  { value: "scheduled", label: "예정", status: "SCHEDULED" },
  { value: "issued", label: "발행함", status: "ISSUED" },
]

export function parseTaxInvoiceTab(value: string | undefined): TaxInvoiceTab {
  return value === "scheduled" || value === "issued" ? value : "pending"
}

/** 탭별 목록: 발행할 것 = 오래된 순, 예정 = 가까운 순, 발행함 = 최근 발행 순 */
export function itemsForTab(items: TaxInvoiceItem[], tab: TaxInvoiceTab): TaxInvoiceItem[] {
  const status = TAX_INVOICE_TABS.find((t) => t.value === tab)!.status
  const picked = items.filter((item) => item.status === status)
  if (tab === "issued") {
    return picked.sort((a, b) => (b.issuedAt ?? "").localeCompare(a.issuedAt ?? "") || b.writeDate.localeCompare(a.writeDate))
  }
  // 최근 날짜(작성일자)부터 위에
  return picked.sort((a, b) => b.writeDate.localeCompare(a.writeDate) || a.partyName.localeCompare(b.partyName, "ko"))
}

/** 목록 줄 제목: 건별 "거래처", 월 합산 "조은푸드 12월 · 18건 합계" */
export function taxItemTitle(item: TaxInvoiceItem): string {
  if (item.kind === "MONTHLY" && item.month) {
    return `${item.partyName} ${Number(item.month.slice(5, 7))}월 · ${item.sales.length}건 합계`
  }
  return item.partyName
}

/** 매출 id → 목록 줄의 작은 계산서 표시 */
export type SaleTaxBadges = Record<string, { status: TaxInvoiceStatus; key: string }>

/** 매출 목록 줄의 작은 표시 (대상 아니면 null). 월 합산 매출은 그 묶음 상세로 간다. */
export function saleTaxBadge(
  sale: Pick<TaxSale, "id" | "sale_date" | "payment_method" | "client_id" | "tax_invoice_issued_at">,
  client: Pick<TaxClient, "id" | "invoice_mode"> | null | undefined,
  options: { startDate: string; today: string }
): { status: TaxInvoiceStatus; key: string } | null {
  const mode = invoiceModeOf(client)
  if (!isTaxInvoiceTarget(sale, mode, options.startDate)) return null
  if (mode === "MONTHLY" && client) {
    const month = sale.sale_date.slice(0, 7)
    // 목록에는 그달 매출이 다 없을 수 있어서, 이 매출 하나로 판단한다(발행함은 이 매출 기준)
    const status = sale.tax_invoice_issued_at ? "ISSUED" : monthlyStatus([sale], month, options.today)
    return { status, key: monthlyTaxKey(client.id, month) }
  }
  return { status: perSaleStatus(sale, options.today), key: saleTaxKey(sale.id) }
}

/** 손택스 입력칸 하나: 화면 표시값과 복사값(숫자는 콤마·하이픈 없이) */
export type TaxCopyField = {
  key: string
  label: string
  display: string
  copy: string
  missing: boolean
}

const digits = (value: string) => value.replace(/\D/g, "")

/** 상세 화면의 [복사] 항목: 사업자번호·상호·대표자·주소·업태·종목·이메일·작성일자·품목·공급가액·부가세·합계 */
export function taxCopyFields(item: TaxInvoiceItem): TaxCopyField[] {
  const c = item.recipient.info
  const text = (key: string, label: string, value: string | null | undefined, required: boolean): TaxCopyField => {
    const v = value?.trim() ?? ""
    return { key, label, display: v, copy: v, missing: required && v === "" }
  }
  const bizNo = normalizeBizNo(c?.biz_no ?? "")
  const amount = (key: string, label: string, value: number): TaxCopyField => ({
    key,
    label,
    display: value.toLocaleString("ko-KR"),
    copy: String(value),
    missing: false,
  })
  return [
    {
      key: "biz_no",
      label: "사업자번호",
      display: bizNo ? formatBizNo(bizNo) : "",
      copy: bizNo,
      missing: bizNo === "",
    },
    // 사업자 정보가 없으면 매출에 적힌 청구처 이름이라도 보여 준다(맞는지 확인 필요)
    text("name", "상호", c?.name ?? (item.recipient.kind === "NEED_INFO" ? item.recipient.billingName : ""), true),
    text("ceo_name", "대표자", c?.ceo_name, true),
    text("address", "주소", c?.address, true),
    text("biz_type", "업태", c?.biz_type, true),
    text("biz_item", "종목", c?.biz_item, true),
    text("email", "이메일", c?.contact_email, false),
    { key: "write_date", label: "작성일자", display: item.writeDate, copy: digits(item.writeDate), missing: false },
    text("item_name", "품목", item.itemName, false),
    amount("supply", "공급가액", item.supplyAmount),
    amount("vat", "부가세", item.vatAmount),
    amount("total", "합계", item.totalAmount),
  ]
}

// ── 텔레그램 ─────────────────────────────────────────────

/** 텔레그램 HTML 모드에서 글자 그대로 보이게 */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** 알림 메시지의 ⚠️ 한 줄 (받을 곳 정보가 모자랄 때) */
export function taxAlertWarning(item: Pick<TaxInvoiceItem, "recipient" | "missingFields">): string | null {
  switch (item.recipient.kind) {
    case "NEED_NAME":
      return "⚠️ 청구처가 비어 있어요. 계산서 화면에서 넣어 주세요"
    case "NEED_INFO":
      return "⚠️ 사업자 정보가 없어요. 사업자 정보를 계산서 화면에서 붙여 넣어 주세요"
    case "PARTY":
      return item.missingFields.length > 0 ? "⚠️ 사업자 정보 빈 칸 있음 — 계산서 화면에서 채워 주세요" : null
    default:
      return item.missingFields.length > 0 ? "⚠️ 사업자 정보 빈 칸 있음 — 앱에서 거래처를 채워 주세요" : null
  }
}

export type TaxAlertKind = "new" | "late" | "monthly" | "deadline"

const ALERT_HEADERS: Record<TaxAlertKind, string> = {
  new: "🧾 계산서 발행할 것",
  late: "⏰ 아직 발행 안 됨",
  monthly: "🧾 월 합산 계산서 발행할 것",
  deadline: "⚠️ 10일까지 발행해야 해요",
}

/**
 * 계산서 알림 메시지(HTML). 값은 <code>로 감싸 폰에서 눌러 복사되게 한다.
 * issued면 맨 위에 "✅ 발행함".
 */
export function taxAlertHtml(item: TaxInvoiceItem, kind: TaxAlertKind, issued = false): string {
  const fields = new Map(taxCopyFields(item).map((f) => [f.key, f]))
  const code = (key: string) => {
    const f = fields.get(key)!
    return f.copy ? `<code>${escapeHtml(f.copy)}</code>` : "(빈 칸)"
  }
  const lines = [
    issued ? "✅ 발행함" : ALERT_HEADERS[kind],
    `<b>${escapeHtml(taxItemTitle(item))}</b>`,
    taxAlertWarning(item),
    `사업자번호 ${code("biz_no")}`,
    `상호 ${code("name")}`,
    `작성일자 ${code("write_date")}`,
    `품목 ${code("item_name")}`,
    `공급가액 ${code("supply")}`,
    `부가세 ${code("vat")}`,
    `합계 ${code("total")}`,
  ]
  return lines.filter((l) => l !== null).join("\n")
}

/** 버튼 콜백: tax:i:<매출id> / tax:m:<거래처id>:<YYYY-MM>, 되돌리기는 tax:u:i:… / tax:u:m:… (64바이트 이내) */
export function taxCallbackData(item: Pick<TaxInvoiceItem, "kind" | "saleIds" | "client" | "month">, undo = false): string {
  const target =
    item.kind === "MONTHLY" && item.client && item.month
      ? `m:${item.client.id}:${item.month}`
      : `i:${item.saleIds[0]}`
  return undo ? `tax:u:${target}` : `tax:${target}`
}

export type TaxCallback =
  | { undo: boolean; kind: "SALE"; saleId: string }
  | { undo: boolean; kind: "MONTHLY"; clientId: string; month: string }

export function parseTaxCallback(data: string): TaxCallback | null {
  const m = data.match(new RegExp(`^tax:(u:)?(?:i:(${UUID})|m:(${UUID}):(\\d{4}-(?:0[1-9]|1[0-2])))$`, "i"))
  if (!m) return null
  const undo = m[1] === "u:"
  if (m[2]) return { undo, kind: "SALE", saleId: m[2].toLowerCase() }
  return { undo, kind: "MONTHLY", clientId: m[3].toLowerCase(), month: m[4] }
}

/** 한 번에 보내는 알림 최대 개수 (넘으면 "앱에서 보기" 안내 한 줄) */
export const MAX_ALERTS_PER_RUN = 20

export type PlannedAlert = { item: TaxInvoiceItem; kind: TaxAlertKind }

/**
 * 저녁 알림 고르기 (매일 18시 서울 — 그날 일이 마무리되는 시간):
 * 1) 건별 대기 중 첫 알림을 안 보낸 것 → new
 * 2) 건별 대기 중 매출일이 3일 이상 지났고 재알림을 안 보낸 것 → late (첫 알림을 이미 보낸 것만)
 * 3) 매달 말일: 이번 달 월 합산 대기 묶음(조은푸드 육대장·이화수) → monthly
 * 4) 매달 8일: 지난달 미발행 남은 것 전부(위에서 이미 고른 것 빼고) → deadline
 */
export function planDailyAlerts(items: TaxInvoiceItem[], today: string): PlannedAlert[] {
  const plan: PlannedAlert[] = []
  const picked = new Set<string>()
  const add = (item: TaxInvoiceItem, kind: TaxAlertKind) => {
    if (picked.has(item.key)) return
    picked.add(item.key)
    plan.push({ item, kind })
  }
  const byDate = [...items].sort((a, b) => a.writeDate.localeCompare(b.writeDate) || a.key.localeCompare(b.key))
  const lateLimit = addDaysToDate(today, -3)

  for (const item of byDate) {
    if (item.kind !== "SALE" || item.status !== "PENDING") continue
    const sale = item.sales[0]
    if (!sale.tax_invoice_notified_at) add(item, "new")
    else if (!sale.tax_invoice_reminded_at && sale.sale_date <= lateLimit) add(item, "late")
  }

  const day = Number(today.slice(8, 10))
  const thisMonth = today.slice(0, 7)
  const lastMonth = addDaysToDate(`${thisMonth}-01`, -1).slice(0, 7)
  if (today === getMonthRange(`${thisMonth}-01`).to) {
    for (const item of byDate) {
      if (item.kind === "MONTHLY" && item.month === thisMonth && item.status === "PENDING") add(item, "monthly")
    }
  }
  if (day === 8) {
    for (const item of byDate) {
      if (item.status === "PENDING" && item.writeDate.slice(0, 7) === lastMonth) add(item, "deadline")
    }
  }
  return plan
}

/** 매출일 알림 시각(서울, 시). 그날 일이 마무리되는 저녁 6시 — pg_cron bisang-tax-reminder도 이 시각 */
export const TAX_ALERT_HOUR = 18

/**
 * 저장 즉시 알림을 보낼지: 건별·대기·첫 알림 안 보냄, 그리고
 * 지난 날짜 매출이거나 오늘 매출인데 이미 저녁 6시가 지났을 때(6시 전 오늘 매출은 저녁 알림에서)
 */
export function shouldNotifyOnSave(item: TaxInvoiceItem | undefined, today: string, seoulHour: number): boolean {
  if (!item || item.kind !== "SALE" || item.status !== "PENDING") return false
  const sale = item.sales[0]
  if (sale.tax_invoice_notified_at) return false
  return sale.sale_date < today || seoulHour >= TAX_ALERT_HOUR
}
