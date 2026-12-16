import { describe, expect, it } from "vitest"

import {
  defaultSettlementMonth,
  driverPayouts,
  formatBizNo,
  isLastDayOfMonth,
  ledgerFileName,
  ledgerPeriodLabel,
  ledgerTotals,
  palletsFromNote,
  shiftMonth,
  toLedgerRows,
  type LedgerDispatch,
} from "./client-ledger"

function d(partial: Partial<LedgerDispatch>): LedgerDispatch {
  return {
    id: "x",
    dispatch_date: "2026-11-02",
    client_id: "c",
    origin: "인천남동 조은푸드",
    destination: "동탄CJ 2센터",
    pallet_count: null,
    cargo_note: null,
    freight_amount: 260000,
    fee_amount: 40000,
    driver_name_snapshot: "박민성",
    driver_phone_snapshot: "010-1111-2222",
    plate_no_snapshot: "인천83바4765",
    driver_paid_at: null,
    ...partial,
  }
}

describe("palletsFromNote", () => {
  it("물량 글에서 파렛 숫자를 꺼낸다", () => {
    expect(palletsFromNote("냉장14p")).toBe(14)
    expect(palletsFromNote("냉동 3 p")).toBe(3)
    expect(palletsFromNote("2파렛")).toBe(2)
    expect(palletsFromNote("16빠")).toBe(16)
    expect(palletsFromNote("냉동")).toBeNull()
    expect(palletsFromNote(null)).toBeNull()
  })
})

describe("toLedgerRows", () => {
  const names = new Map([
    ["인천남동 조은푸드", "조은푸드"],
    ["동탄CJ 2센터", "CJ프레시웨이 동탄2센터"],
  ])

  it("원장 표기·물량·세액을 채우고 날짜순으로 놓는다", () => {
    const rows = toLedgerRows(
      [
        d({ id: "b", dispatch_date: "2026-11-10", cargo_note: "냉장14p", pallet_count: 10 }),
        d({ id: "a", dispatch_date: "2026-11-04", destination: " 광주  삼진냉장 ", pallet_count: 2, freight_amount: 180000 }),
      ],
      names
    )
    expect(rows.map((r) => r.id)).toEqual(["a", "b"])
    expect(rows[0]).toMatchObject({
      origin: "조은푸드",
      destination: "광주 삼진냉장",
      pallets: 2,
      supply: 180000,
      tax: 18000,
      total: 198000,
    })
    // 물량 칸 숫자가 파렛수 칸보다 먼저
    expect(rows[1].pallets).toBe(14)
    expect(rows[1].destination).toBe("CJ프레시웨이 동탄2센터")
  })

  it("11월 육대장 합계가 마감원장과 같다", () => {
    const amounts = [350000, 260000, 260000, 180000, 260000, 200000, 350000, 130000]
    const rows = toLedgerRows(
      amounts.map((freight_amount, i) => d({ id: String(i), freight_amount })),
      names
    )
    expect(ledgerTotals(rows)).toEqual({ supply: 1990000, tax: 199000, total: 2189000 })
  })
})

describe("driverPayouts", () => {
  it("기사별로 운임 − 수수료를 더하고, 미입금이 먼저 온다", () => {
    const list = driverPayouts([
      d({ id: "1", driver_paid_at: "2026-12-15T01:00:00Z" }),
      d({ id: "2", driver_paid_at: "2026-12-15T02:00:00Z" }),
      d({ id: "3", driver_name_snapshot: "이일한", plate_no_snapshot: "경기84바4776", freight_amount: 180000 }),
    ])
    expect(list.map((p) => p.name)).toEqual(["이일한", "박민성"])
    expect(list[0]).toMatchObject({ payout: 140000, paid: false, paidAt: null, count: 1 })
    expect(list[1]).toMatchObject({
      payout: 440000,
      freight: 520000,
      fee: 80000,
      paid: true,
      paidAt: "2026-12-15T02:00:00Z",
      dispatchIds: ["1", "2"],
    })
  })

  it("하나라도 체크 안 됐으면 미입금", () => {
    const [p] = driverPayouts([d({ id: "1", driver_paid_at: "2026-12-15T01:00:00Z" }), d({ id: "2" })])
    expect(p.paid).toBe(false)
    expect(p.paidAt).toBeNull()
  })
})

describe("이름·날짜 도우미", () => {
  it("파일 이름은 기존 마감원장과 같은 모양", () => {
    expect(ledgerFileName("2026-11", "조은푸드 육대장")).toBe("2611_조은푸드_마감원장_육대장.xlsx")
    expect(ledgerFileName("2026-12", "아토무역")).toBe("2612_아토무역_마감원장.xlsx")
  })
  it("거래기간 글", () => {
    expect(ledgerPeriodLabel("2026-11")).toBe("2026년 11월 1일 ~ 11월 30일")
    expect(ledgerPeriodLabel("2028-02")).toBe("2028년 2월 1일 ~ 2월 29일")
  })
  it("사업자번호", () => {
    expect(formatBizNo("1218623226")).toBe("121-86-23226")
    expect(formatBizNo(null)).toBe("")
  })
  it("처음 보여 줄 달: 25일부터 이번 달, 그 전엔 지난달", () => {
    expect(defaultSettlementMonth("2026-12-15")).toBe("2026-11")
    expect(defaultSettlementMonth("2026-12-31")).toBe("2026-12")
    expect(defaultSettlementMonth("2027-01-05")).toBe("2026-12")
  })
  it("달 옮기기·말일", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01")
    expect(shiftMonth("2026-01", -1)).toBe("2025-12")
    expect(isLastDayOfMonth("2026-11-30")).toBe(true)
    expect(isLastDayOfMonth("2026-12-30")).toBe(false)
  })
})
