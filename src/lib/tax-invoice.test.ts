import { describe, expect, it } from "vitest"

import type { TaxInvoiceParty } from "./invoice-party"
import {
  buildRecipientLookup,
  buildTaxInvoiceItems,
  itemsForTab,
  monthlyItemName,
  monthlyStatus,
  monthlyTaxKey,
  parseTaxCallback,
  parseTaxKey,
  perSaleStatus,
  planDailyAlerts,
  resolveTaxRecipient,
  saleItemName,
  saleTaxBadge,
  saleTaxKey,
  shouldNotifyOnSave,
  taxAlertHtml,
  taxAlertWarning,
  taxCallbackData,
  taxCopyFields,
  taxItemTitle,
  taxRecipientNeed,
  type TaxClient,
  type TaxSale,
} from "./tax-invoice"

const C1 = "11111111-1111-4111-8111-111111111111"
const C2 = "22222222-2222-4222-8222-222222222222"
const C3 = "33333333-3333-4333-8333-333333333333"
const C4 = "44444444-4444-4444-8444-444444444444"

function client(overrides: Partial<TaxClient> = {}): TaxClient {
  return {
    id: C1,
    name: "우영로지스",
    biz_no: "1234567890",
    ceo_name: "홍길동",
    address: "서울시 중구",
    biz_type: "운수업",
    biz_item: "화물운송",
    contact_email: "a@b.kr",
    invoice_mode: "PER_SALE",
    ...overrides,
  }
}

let seq = 0
function sale(overrides: Partial<TaxSale> = {}): TaxSale {
  seq += 1
  return {
    id: `aaaaaaaa-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    sale_date: "2026-12-05",
    origin: "평택",
    destination: "이천",
    supply_amount: 150000,
    vat_amount: 15000,
    total_amount: 165000,
    payment_method: "TAX_INVOICE",
    client_id: C1,
    billing_entity_name: null,
    source_minor: null,
    tax_invoice_issued_at: null,
    tax_invoice_notified_at: null,
    tax_invoice_reminded_at: null,
    ...overrides,
  }
}

const OPTS = { startDate: "2026-12-01", today: "2026-12-08" }

describe("상태 계산", () => {
  it("건별: 발행함 / 예정(오늘 뒤) / 대기", () => {
    expect(perSaleStatus({ sale_date: "2026-12-01", tax_invoice_issued_at: "x" }, "2026-12-08")).toBe("ISSUED")
    expect(perSaleStatus({ sale_date: "2026-12-09", tax_invoice_issued_at: null }, "2026-12-08")).toBe("SCHEDULED")
    expect(perSaleStatus({ sale_date: "2026-12-08", tax_invoice_issued_at: null }, "2026-12-08")).toBe("PENDING")
  })

  it("월 합산: 말일 전이면 예정, 말일부터 대기, 모두 발행이면 발행함", () => {
    const open = [{ tax_invoice_issued_at: null }]
    expect(monthlyStatus(open, "2026-12", "2026-12-30")).toBe("SCHEDULED")
    expect(monthlyStatus(open, "2026-12", "2026-12-31")).toBe("PENDING")
    expect(monthlyStatus(open, "2026-12", "2027-01-01")).toBe("PENDING")
    expect(monthlyStatus([{ tax_invoice_issued_at: "x" }, { tax_invoice_issued_at: null }], "2026-11", "2026-12-08")).toBe("PENDING")
    expect(monthlyStatus([{ tax_invoice_issued_at: "x" }, { tax_invoice_issued_at: "y" }], "2026-12", "2026-12-08")).toBe("ISSUED")
  })
})

describe("품목", () => {
  it("운송료(출발→도착), 둘 다 없으면 운송료", () => {
    expect(saleItemName({ origin: "평택", destination: "이천" })).toBe("운송료(평택→이천)")
    expect(saleItemName({ origin: " ", destination: "" })).toBe("운송료")
    expect(saleItemName({ origin: "평택", destination: "" })).toBe("운송료(평택)")
  })
  it("월 합산: 운송료(12월 N건)", () => {
    expect(monthlyItemName("2026-12", 18)).toBe("운송료(12월 18건)")
    expect(monthlyItemName("2027-01", 2)).toBe("운송료(1월 2건)")
  })
})

describe("열쇠·콜백", () => {
  it("상세 주소 열쇠를 풀고 만든다", () => {
    expect(parseTaxKey(saleTaxKey(C1))).toEqual({ kind: "SALE", saleId: C1 })
    expect(parseTaxKey(monthlyTaxKey(C2, "2026-12"))).toEqual({ kind: "MONTHLY", clientId: C2, month: "2026-12" })
    expect(parseTaxKey("s-abc")).toBeNull()
    expect(parseTaxKey(`m-${C2}-2026-13`)).toBeNull()
  })

  it("텔레그램 버튼 콜백은 64바이트 이내이고 다시 풀린다", () => {
    const [monthly] = buildTaxInvoiceItems(
      [sale({ client_id: C2, sale_date: "2026-11-30" })],
      [client({ id: C2, name: "조은푸드 육대장", invoice_mode: "MONTHLY" })],
      { startDate: "2026-11-01", today: "2026-12-08" }
    )
    const undo = taxCallbackData(monthly, true)
    expect(undo).toBe(`tax:u:m:${C2}:2026-11`)
    expect(Buffer.byteLength(undo)).toBeLessThanOrEqual(64)
    expect(parseTaxCallback(undo)).toEqual({ undo: true, kind: "MONTHLY", clientId: C2, month: "2026-11" })

    const s = sale()
    const [single] = buildTaxInvoiceItems([s], [client()], OPTS)
    expect(taxCallbackData(single)).toBe(`tax:i:${s.id}`)
    expect(parseTaxCallback(`tax:i:${s.id}`)).toEqual({ undo: false, kind: "SALE", saleId: s.id })
    expect(parseTaxCallback("tax:x:1")).toBeNull()
    expect(parseTaxCallback(`cancel:sales:${s.id}`)).toBeNull()
  })
})

describe("buildTaxInvoiceItems (대상·월 합산 묶기)", () => {
  const clients = [
    client(),
    client({ id: C2, name: "조은푸드 육대장", invoice_mode: "MONTHLY" }),
    client({ id: C3, name: "조은푸드 이화수", invoice_mode: "MONTHLY", ceo_name: null }),
    client({ id: C4, name: "안 받는 곳", invoice_mode: "NONE" }),
  ]

  it("세금계산서 아닌 매출·시작일 전·발행 안 함 거래처는 빠진다", () => {
    const items = buildTaxInvoiceItems(
      [
        sale({ payment_method: "CASH" }),
        sale({ sale_date: "2026-11-30" }),
        sale({ client_id: C4 }),
        sale(),
      ],
      clients,
      OPTS
    )
    expect(items).toHaveLength(1)
    expect(items[0].kind).toBe("SALE")
    expect(items[0].itemName).toBe("운송료(평택→이천)")
    expect(items[0].status).toBe("PENDING")
  })

  it("월 합산은 (거래처, 연월)로 묶고 금액은 저장값 합 — 조은푸드 두 곳은 두 묶음", () => {
    const items = buildTaxInvoiceItems(
      [
        sale({ client_id: C2, sale_date: "2026-12-02", supply_amount: 100000, vat_amount: 10000, total_amount: 110000 }),
        sale({ client_id: C2, sale_date: "2026-12-03", supply_amount: 33333, vat_amount: 3333, total_amount: 36666 }),
        sale({ client_id: C3, sale_date: "2026-12-04" }),
      ],
      clients,
      OPTS
    )
    const monthly = items.filter((i) => i.kind === "MONTHLY")
    expect(monthly).toHaveLength(2)
    const yuk = monthly.find((i) => i.client?.id === C2)!
    expect(yuk.key).toBe(monthlyTaxKey(C2, "2026-12"))
    expect(yuk.writeDate).toBe("2026-12-31")
    expect(yuk.status).toBe("SCHEDULED")
    expect(yuk.supplyAmount).toBe(133333)
    expect(yuk.vatAmount).toBe(13333)
    expect(yuk.totalAmount).toBe(146666)
    expect(yuk.itemName).toBe("운송료(12월 2건)")
    expect(taxItemTitle(yuk)).toBe("조은푸드 육대장 12월 · 2건 합계")
    const ihwa = monthly.find((i) => i.client?.id === C3)!
    expect(ihwa.missingFields).toEqual(["ceo_name"])
  })

  it("거래처 없는 매출은 건별 + 사업자 정보 입력 필요", () => {
    const [item] = buildTaxInvoiceItems([sale({ client_id: null, billing_entity_name: "주주부린물류" })], clients, OPTS)
    expect(item.kind).toBe("SALE")
    expect(item.recipient.kind).toBe("NEED_INFO")
    expect(taxRecipientNeed(item)).toBe("사업자 정보 입력 필요")
    expect(item.partyName).toBe("주주부린물류")
  })

  it("탭 정렬: 발행할 것 오래된 순, 예정 가까운 순, 발행함 최근 순", () => {
    const items = buildTaxInvoiceItems(
      [
        sale({ sale_date: "2026-12-07" }),
        sale({ sale_date: "2026-12-02" }),
        sale({ sale_date: "2026-12-20" }),
        sale({ sale_date: "2026-12-10" }),
        sale({ sale_date: "2026-12-03", tax_invoice_issued_at: "2026-12-04T01:00:00Z" }),
        sale({ sale_date: "2026-12-01", tax_invoice_issued_at: "2026-12-06T01:00:00Z" }),
      ],
      clients,
      OPTS
    )
    expect(itemsForTab(items, "pending").map((i) => i.writeDate)).toEqual(["2026-12-07", "2026-12-02"])
    expect(itemsForTab(items, "scheduled").map((i) => i.writeDate)).toEqual(["2026-12-20", "2026-12-10"])
    expect(itemsForTab(items, "issued").map((i) => i.writeDate)).toEqual(["2026-12-01", "2026-12-03"])
  })
})

describe("saleTaxBadge (매출 목록 작은 표시)", () => {
  it("대상 아니면 없음, 건별·월 합산 열쇠", () => {
    expect(saleTaxBadge(sale({ payment_method: "TRANSFER" }), client(), OPTS)).toBeNull()
    expect(saleTaxBadge(sale(), undefined, OPTS)?.status).toBe("PENDING")
    const s = sale({ client_id: C2 })
    expect(saleTaxBadge(s, { id: C2, invoice_mode: "MONTHLY" }, OPTS)).toEqual({
      status: "SCHEDULED",
      key: monthlyTaxKey(C2, "2026-12"),
    })
    expect(saleTaxBadge(s, { id: C2, invoice_mode: "NONE" }, OPTS)).toBeNull()
  })
})

describe("taxCopyFields (손택스 복사값)", () => {
  it("숫자는 콤마·하이픈 없이 복사, 화면은 콤마", () => {
    const [item] = buildTaxInvoiceItems([sale({ supply_amount: 1234567, vat_amount: 123457, total_amount: 1358024 })], [client()], OPTS)
    const f = Object.fromEntries(taxCopyFields(item).map((x) => [x.key, x]))
    expect(f.biz_no).toMatchObject({ display: "123-45-67890", copy: "1234567890", missing: false })
    expect(f.supply).toMatchObject({ display: "1,234,567", copy: "1234567" })
    expect(f.vat.copy).toBe("123457")
    expect(f.total.copy).toBe("1358024")
    expect(f.write_date).toMatchObject({ display: "2026-12-05", copy: "20261205" })
    expect(f.item_name.copy).toBe("운송료(평택→이천)")
    expect(Object.keys(f)).toEqual([
      "biz_no", "name", "ceo_name", "address", "biz_type", "biz_item", "email",
      "write_date", "item_name", "supply", "vat", "total",
    ])
  })

  it("빈 칸은 missing (이메일은 필수 아님)", () => {
    const [item] = buildTaxInvoiceItems([sale()], [client({ biz_no: null, address: " ", contact_email: null })], OPTS)
    const f = Object.fromEntries(taxCopyFields(item).map((x) => [x.key, x]))
    expect(f.biz_no.missing).toBe(true)
    expect(f.address.missing).toBe(true)
    expect(f.email.missing).toBe(false)
  })
})

describe("텔레그램 메시지·알림 고르기", () => {
  it("값은 <code>로, HTML 글자는 바꿔 쓴다", () => {
    const [item] = buildTaxInvoiceItems([sale({ origin: "A<B", destination: "C&D" })], [client()], OPTS)
    const html = taxAlertHtml(item, "new")
    expect(html).toContain("<code>1234567890</code>")
    expect(html).toContain("<code>운송료(A&lt;B→C&amp;D)</code>")
    expect(html.startsWith("🧾")).toBe(true)
    expect(taxAlertHtml(item, "new", true).startsWith("✅ 발행함")).toBe(true)
  })

  it("저장 즉시 알림은 건별·대기·첫 알림 전, 오늘 매출은 저녁 6시 지나서만", () => {
    const [today] = buildTaxInvoiceItems([sale({ sale_date: "2026-12-08" })], [client()], OPTS) // 매출일 = 오늘
    expect(shouldNotifyOnSave(today, "2026-12-08", 17)).toBe(false) // 저녁 알림에서
    expect(shouldNotifyOnSave(today, "2026-12-08", 18)).toBe(true)
    const [past] = buildTaxInvoiceItems([sale({ sale_date: "2026-12-05" })], [client()], OPTS)
    expect(shouldNotifyOnSave(past, "2026-12-08", 9)).toBe(true)
    const [future] = buildTaxInvoiceItems([sale({ sale_date: "2026-12-09" })], [client()], OPTS)
    expect(shouldNotifyOnSave(future, "2026-12-08", 20)).toBe(false)
    const [sent] = buildTaxInvoiceItems([sale({ sale_date: "2026-12-05", tax_invoice_notified_at: "x" })], [client()], OPTS)
    expect(shouldNotifyOnSave(sent, "2026-12-08", 20)).toBe(false)
    expect(shouldNotifyOnSave(undefined, "2026-12-08", 20)).toBe(false)
  })

  it("저녁 알림: 첫 알림, 3일 지난 재알림(한 번), 예정·발행함은 빼기", () => {
    const items = buildTaxInvoiceItems(
      [
        sale({ sale_date: "2026-12-08" }), // new
        sale({ sale_date: "2026-12-05", tax_invoice_notified_at: "x" }), // late (12-05 ≤ 12-05)
        sale({ sale_date: "2026-12-06", tax_invoice_notified_at: "x" }), // 아직 3일 안 됨
        sale({ sale_date: "2026-12-01", tax_invoice_notified_at: "x", tax_invoice_reminded_at: "y" }), // 재알림 끝
        sale({ sale_date: "2026-12-09" }), // 예정
        sale({ sale_date: "2026-12-02", tax_invoice_issued_at: "z" }), // 발행함
      ],
      [client()],
      OPTS
    )
    const plan = planDailyAlerts(items, "2026-12-08")
    expect(plan.map((p) => [p.item.writeDate, p.kind])).toEqual([
      ["2026-12-05", "late"],
      ["2026-12-08", "new"],
    ])
  })

  it("말일: 이번 달 월 합산 묶음, 8일: 지난달 미발행 전부 10일 기한", () => {
    const clients = [client(), client({ id: C2, name: "조은푸드 육대장", invoice_mode: "MONTHLY" })]
    const sales = [
      sale({ client_id: C2, sale_date: "2026-12-10" }),
      sale({ client_id: C2, sale_date: "2026-12-20" }),
      sale({ sale_date: "2026-12-15", tax_invoice_notified_at: "x", tax_invoice_reminded_at: "y" }),
    ]
    const dec30 = planDailyAlerts(buildTaxInvoiceItems(sales, clients, { startDate: "2026-12-01", today: "2026-12-30" }), "2026-12-30")
    expect(dec30.filter((p) => p.kind === "monthly")).toEqual([])
    const dec31 = planDailyAlerts(buildTaxInvoiceItems(sales, clients, { startDate: "2026-12-01", today: "2026-12-31" }), "2026-12-31")
    expect(dec31.filter((p) => p.kind === "monthly").map((p) => p.item.saleIds.length)).toEqual([2])
    const jan1 = planDailyAlerts(buildTaxInvoiceItems(sales, clients, { startDate: "2026-12-01", today: "2027-01-01" }), "2027-01-01")
    expect(jan1.filter((p) => p.kind === "monthly")).toEqual([])

    const jan8 = planDailyAlerts(buildTaxInvoiceItems(sales, clients, { startDate: "2026-12-01", today: "2027-01-08" }), "2027-01-08")
    expect(jan8.map((p) => [p.item.kind, p.kind])).toEqual([
      ["SALE", "deadline"],
      ["MONTHLY", "deadline"],
    ])

    const jan3 = planDailyAlerts(buildTaxInvoiceItems(sales, clients, { startDate: "2026-12-01", today: "2027-01-03" }), "2027-01-03")
    expect(jan3).toEqual([])
  })
})

describe("받을 곳 정하기 (청구처 매출)", () => {
  const P1 = "55555555-5555-4555-8555-555555555555"
  const party = (overrides: Partial<TaxInvoiceParty> = {}): TaxInvoiceParty => ({
    id: P1,
    name: "주식회사 더엠컴퍼니",
    name_key: "더엠컴퍼니",
    biz_no: "123-45-67891",
    ceo_name: "김철수",
    address: "서울시 중구 1",
    biz_type: "운수업",
    biz_item: "주선",
    contact_email: "m@m.kr",
    photo_paths: [],
    ...overrides,
  })

  it("거래처 연결이 있으면 거래처 (청구처 이름은 안 봄)", () => {
    const lookup = buildRecipientLookup([client()], [party({ name: "우영로지스" })])
    const r = resolveTaxRecipient({ client_id: C1, billing_entity_name: "우영로지스" }, lookup)
    expect(r.kind).toBe("CLIENT")
  })

  it("청구처 이름 정규화로 청구처 사업자 정보를 찾는다", () => {
    const lookup = buildRecipientLookup([], [party()])
    const r = resolveTaxRecipient({ client_id: null, billing_entity_name: " 더엠 컴퍼니(주) " }, lookup)
    expect(r.kind).toBe("PARTY")
    expect(r.info?.name).toBe("주식회사 더엠컴퍼니")
  })

  it("청구처 정보가 없으면 같은 이름 거래처 (같은 이름이 둘이면 안 맞춤)", () => {
    const named = [client({ id: C2, name: "㈜ 롤랩" }), client({ id: C3, name: "가나" }), client({ id: C4, name: "가 나" })]
    const lookup = buildRecipientLookup([], [], named)
    expect(resolveTaxRecipient({ client_id: null, billing_entity_name: "롤랩" }, lookup)).toMatchObject({
      kind: "CLIENT_NAME",
      client: { id: C2 },
    })
    expect(resolveTaxRecipient({ client_id: null, billing_entity_name: "가나" }, lookup).kind).toBe("NEED_INFO")
  })

  it("청구처 사업자 정보가 거래처 이름보다 먼저", () => {
    const lookup = buildRecipientLookup([], [party({ name: "롤랩" })], [client({ id: C2, name: "롤랩" })])
    expect(resolveTaxRecipient({ client_id: null, billing_entity_name: "롤랩" }, lookup).kind).toBe("PARTY")
  })

  it("청구처 이름이 비었거나 (주)뿐이면 청구처 입력 필요", () => {
    const lookup = buildRecipientLookup([], [party()])
    expect(resolveTaxRecipient({ client_id: null, billing_entity_name: null }, lookup).kind).toBe("NEED_NAME")
    expect(resolveTaxRecipient({ client_id: null, billing_entity_name: " (주) " }, lookup).kind).toBe("NEED_NAME")
  })

  it("거래처가 MONTHLY여도 청구처 이름으로 찾은 거래처 매출은 건별", () => {
    const items = buildTaxInvoiceItems(
      [sale({ client_id: null, billing_entity_name: "조은푸드 육대장" })],
      [],
      { ...OPTS, nameClients: [client({ id: C2, name: "조은푸드 육대장", invoice_mode: "MONTHLY" })] }
    )
    expect(items).toHaveLength(1)
    expect(items[0].kind).toBe("SALE")
    expect(items[0].recipient.kind).toBe("CLIENT_NAME")
    expect(items[0].missingFields).toEqual([])
  })

  it("청구처 매출 복사값·제목·알림 문구", () => {
    const [found] = buildTaxInvoiceItems([sale({ client_id: null, billing_entity_name: "더엠컴퍼니" })], [], {
      ...OPTS,
      parties: [party({ ceo_name: null })],
    })
    const f = Object.fromEntries(taxCopyFields(found).map((x) => [x.key, x]))
    expect(f.name.copy).toBe("주식회사 더엠컴퍼니")
    expect(f.biz_no.copy).toBe("1234567891")
    expect(f.ceo_name.missing).toBe(true)
    expect(found.partyName).toBe("주식회사 더엠컴퍼니")
    expect(found.missingFields).toEqual(["ceo_name"])
    expect(taxAlertWarning(found)).toContain("계산서 화면에서 채워")

    const [noInfo] = buildTaxInvoiceItems([sale({ client_id: null, billing_entity_name: "모르는곳" })], [], OPTS)
    const g = Object.fromEntries(taxCopyFields(noInfo).map((x) => [x.key, x]))
    expect(g.name.display).toBe("모르는곳")
    expect(g.biz_no.missing).toBe(true)
    expect(taxAlertHtml(noInfo, "new")).toContain("사업자 정보를 계산서 화면에서 붙여 넣어 주세요")

    const [noName] = buildTaxInvoiceItems(
      [sale({ client_id: null, billing_entity_name: null, source_minor: "김기사" })],
      [],
      OPTS
    )
    expect(noName.recipient.kind).toBe("NEED_NAME")
    expect(noName.partyName).toBe("김기사")
    expect(taxRecipientNeed(noName)).toBe("청구처 입력 필요")
    expect(taxAlertHtml(noName, "new")).toContain("청구처가 비어 있어요. 계산서 화면에서 넣어 주세요")
    const h = Object.fromEntries(taxCopyFields(noName).map((x) => [x.key, x]))
    expect(h.name.display).toBe("")
    expect(h.name.missing).toBe(true)
  })

  it("거래처 연결 매출은 예전처럼 (알림 문구 없음)", () => {
    const [item] = buildTaxInvoiceItems([sale()], [client()], OPTS)
    expect(item.recipient.kind).toBe("CLIENT")
    expect(taxRecipientNeed(item)).toBeNull()
    expect(taxAlertWarning(item)).toBeNull()
  })
})
