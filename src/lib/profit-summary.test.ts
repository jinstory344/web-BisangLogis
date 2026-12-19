import { describe, expect, it } from "vitest"

import { summarizeProfit } from "./profit-summary"

describe("summarizeProfit", () => {
  it("매출 합계금액 + 배차 수수료(부가세 포함) − 지출", () => {
    const result = summarizeProfit(
      [
        { supply_amount: 1000000, total_amount: 1100000 }, // 세금계산서
        { supply_amount: 500000, total_amount: 500000 }, // 현금: 세액 없음
      ],
      [{ fee_amount: 30000 }, { fee_amount: 0 }, { fee_amount: 10000 }],
      [{ amount: 400000 }, { amount: 100000 }]
    )

    expect(result.salesSupply).toBe(1500000)
    expect(result.salesVat).toBe(100000)
    expect(result.salesTotal).toBe(1600000)
    expect(result.feeSupply).toBe(40000)
    expect(result.feeVat).toBe(4000)
    expect(result.feeTotal).toBe(44000)
    expect(result.expense).toBe(500000)
    expect(result.profit).toBe(1600000 + 44000 - 500000)
  })

  it("수수료 부가세는 건마다 반올림해서 더한다", () => {
    // 15 → 1.5 → 2, 14 → 1.4 → 1
    const result = summarizeProfit([], [{ fee_amount: 15 }, { fee_amount: 14 }], [])
    expect(result.feeVat).toBe(3)
    expect(result.feeTotal).toBe(32)
  })

  it("자료가 없으면 모두 0", () => {
    const result = summarizeProfit([], [], [])
    expect(result.profit).toBe(0)
    expect(result.feeTotal).toBe(0)
  })

  it("지출이 더 크면 수익이 마이너스", () => {
    const result = summarizeProfit(
      [{ supply_amount: 100000, total_amount: 100000 }],
      [],
      [{ amount: 250000 }]
    )
    expect(result.profit).toBe(-150000)
  })
})
