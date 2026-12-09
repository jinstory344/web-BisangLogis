import { describe, expect, it } from "vitest"

import {
  asHistory,
  isMyPlate,
  lastBilling,
  lastPayment,
  rankOrderers,
  rankSaleStarts,
  saleGroupKey,
  type SaleHistoryRow,
} from "@/lib/telegram/sale-suggest"
import { clientOrigins, originDestinations, routeDriverAmounts } from "@/lib/telegram/dispatch-suggest"

function row(over: Partial<SaleHistoryRow>): SaleHistoryRow {
  return {
    sale_date: "2026-12-01",
    client_id: null,
    source_major: "지인",
    source_sub: null,
    source_minor: null,
    origin: "평택",
    destination: "이천",
    supply_amount: 300000,
    payment_method: "TAX_INVOICE",
    billing_entity_name: null,
    contact_name: null,
    order_contact_phone: null,
    ...over,
  }
}

// 최근 것 먼저
const history: SaleHistoryRow[] = [
  row({
    sale_date: "2026-12-08",
    client_id: "A",
    source_major: "거래처",
    source_minor: "아토무역",
    origin: "평택",
    destination: "부산",
  }),
  row({
    sale_date: "2026-12-07",
    source_major: "카카오톡",
    source_sub: "스마일",
    source_minor: "김오더",
    order_contact_phone: "010-1111-2222",
    billing_entity_name: "스마일물류",
    payment_method: "TRANSFER",
  }),
  row({
    sale_date: "2026-12-06",
    client_id: "A",
    source_major: "거래처",
    source_minor: "아토무역",
    origin: "평택",
    destination: "이천",
    supply_amount: 250000,
  }),
  row({ sale_date: "2026-12-05", source_major: "카카오톡", source_sub: "스마일", source_minor: "박오더" }),
  row({
    sale_date: "2026-12-04",
    source_major: "카카오톡",
    source_sub: "스마일",
    source_minor: "김오더",
    billing_entity_name: "옛상호",
  }),
  row({ sale_date: "2026-12-03", client_id: "B", source_major: "거래처", source_minor: "조은물류" }),
  row({ sale_date: "2026-12-02", source_major: "24시콜화물", source_minor: "콜" }),
]

describe("매출 버튼 후보", () => {
  it("첫 화면: 거래처는 많이 낸 순, 외부 출처는 대분류·하위분류로", () => {
    const { clientIds, sources } = rankSaleStarts(history)
    expect(clientIds).toEqual(["A", "B"])
    expect(sources).toEqual([
      { major: "카카오톡", sub: "스마일" },
      { major: "24시콜화물", sub: null },
    ])
  })

  it("오더자: 자주 받은 순, 번호·청구처는 최근 값", () => {
    const orderers = rankOrderers(history, { major: "카카오톡", sub: "스마일" })
    expect(orderers).toEqual([
      { name: "김오더", phone: "010-1111-2222", billing: "스마일물류" },
      { name: "박오더", phone: null, billing: null },
    ])
  })

  it("지불 방법·청구처는 같은 묶음의 최근 값", () => {
    expect(lastPayment(history, "s:카카오톡|스마일")).toBe("TRANSFER")
    expect(lastPayment(history, "c:없음")).toBe("TAX_INVOICE")
    expect(lastBilling(history, { major: "카카오톡", sub: "스마일" }, "김오더")).toBe("스마일물류")
    expect(lastBilling(history, { major: "카카오톡", sub: "스마일" }, null)).toBeNull()
  })

  it("배차 버튼 함수로 거래처의 상차지·하차지·금액(공급가)", () => {
    const h = asHistory(history)
    const key = saleGroupKey({ client_id: "A", source_major: "거래처", source_sub: null })
    expect(clientOrigins(h, key)).toEqual(["평택"])
    expect(originDestinations(h, key, "평택").map((r) => r.destination)).toEqual(["부산", "이천"])
    expect(routeDriverAmounts(h, key, "평택", "이천")).toEqual([250000])
  })

  it("내 차량번호: 지역 이름이 있든 없든 뒤 7자리로", () => {
    expect(isMyPlate("86바7754", "서울86바7754")).toBe(true)
    expect(isMyPlate("서울 86바 7754", "서울86바7754")).toBe(true)
    expect(isMyPlate("85아1234", "서울86바7754")).toBe(false)
    expect(isMyPlate("86바7754", null)).toBe(false)
  })
})

describe("내 차량정보 메모 읽기", () => {
  it("메모 모양(차량번호·이름·번호·경로·운임)을 기사 문자처럼 읽는다", async () => {
    const { parseDriverText } = await import("@/lib/telegram/driver-text")
    const parsed = parseDriverText(
      ["서울86바7754", "김진승", "010-1234-5678", "이천백사-부산사상", "운임30만원"],
      "2026-12-09"
    )
    expect(parsed?.plateNo.replace(/\s/g, "")).toContain("86바7754")
    expect(parsed?.driverName).toBe("김진승")
    expect(parsed?.origin).toBe("이천백사")
    expect(parsed?.destination).toBe("부산사상")
    expect(parsed?.driverAmount).toBe(300000)
  })
})
