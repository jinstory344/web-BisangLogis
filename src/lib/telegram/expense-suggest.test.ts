import { describe, expect, it } from "vitest"

import {
  defaultCard,
  parseAmountWithLiters,
  parseMonthsText,
  rankCards,
  rankCategories,
  topMinors,
  recentAmounts,
  type ExpenseHistoryRow,
} from "@/lib/telegram/expense-suggest"

function row(over: Partial<ExpenseHistoryRow>): ExpenseHistoryRow {
  return {
    expense_date: "2026-12-01",
    category_major: "차량",
    category_minor: "주유비",
    amount: 80000,
    card_name: "신한복지",
    installment_no: null,
    installment_months: null,
    ...over,
  }
}

// 최근 것 먼저
const history: ExpenseHistoryRow[] = [
  row({ expense_date: "2026-12-08", amount: 90000, card_name: "삼성" }),
  row({
    expense_date: "2026-12-07",
    category_major: "생활",
    category_minor: "식비",
    amount: 12000,
    card_name: "우리기업",
  }),
  row({ expense_date: "2026-12-06", amount: 80000 }),
  row({ expense_date: "2026-12-05", amount: 90000 }),
  row({ expense_date: "2026-12-04", category_minor: "정비", amount: 300000, installment_no: 1, installment_months: 3 }),
  row({ expense_date: "2027-01-04", category_minor: "정비", amount: 100000, installment_no: 2, installment_months: 3 }),
]

const categories = [
  { major: "생활", minor: "식비" },
  { major: "생활", minor: "통신" },
  { major: "차량", minor: "정비" },
  { major: "차량", minor: "주유비" },
]

describe("지출 버튼 후보", () => {
  it("항목·세부 항목은 많이 쓴 순", () => {
    expect(rankCategories(categories, history)).toEqual([
      { major: "차량", minors: ["주유비", "정비"] },
      { major: "생활", minors: ["식비", "통신"] },
    ])
  })

  it("최근 금액: 겹치지 않게, 할부는 빼고", () => {
    expect(recentAmounts(history, "차량", "주유비")).toEqual([90000, 80000])
    expect(recentAmounts(history, "차량", "정비")).toEqual([])
  })

  it("기본 카드: 그 세부 항목 최근 카드 → 많이 쓴 카드 → 첫 카드", () => {
    const cards = ["신한복지", "삼성", "우리기업"]
    expect(defaultCard(history, cards, "차량", "주유비")).toBe("삼성")
    expect(defaultCard(history, cards, "생활", "통신")).toBe("신한복지")
    expect(defaultCard([], cards, "생활", "통신")).toBe("신한복지")
    expect(defaultCard([], [], "생활", "통신")).toBeNull()
  })

  it("카드 버튼은 많이 쓴 순(같으면 목록 순서)", () => {
    expect(rankCards(history, ["우리기업", "삼성", "신한복지", "롯데"])).toEqual([
      "신한복지",
      "우리기업",
      "삼성",
      "롯데",
    ])
  })

  it("금액 글: 숫자만·만·천 단위·리터", () => {
    expect(parseAmountWithLiters("8")).toEqual({ amount: 80000, liters: null })
    expect(parseAmountWithLiters("8.5")).toEqual({ amount: 85000, liters: null })
    expect(parseAmountWithLiters("15000")).toEqual({ amount: 15000, liters: null })
    expect(parseAmountWithLiters("80,000")).toEqual({ amount: 80000, liters: null })
    expect(parseAmountWithLiters("8,50")).toEqual({ amount: 80000, liters: 50 })
    expect(parseAmountWithLiters("8만,50")).toEqual({ amount: 80000, liters: 50 })
    expect(parseAmountWithLiters("8, 50.5")).toEqual({ amount: 80000, liters: 50.5 })
    expect(parseAmountWithLiters("팔만")).toBeNull()
  })

  it("할부 개월 수: 2~12", () => {
    expect(parseMonthsText("6")).toBe(6)
    expect(parseMonthsText("6개월")).toBe(6)
    expect(parseMonthsText("할부 10")).toBe(10)
    expect(parseMonthsText("1")).toBeNull()
    expect(parseMonthsText("24")).toBeNull()
    expect(parseMonthsText("안녕")).toBeNull()
  })

  it("첫 화면 세부 항목: 쓴 것만 많이 쓴 순, 하나도 없으면 목록 앞쪽", () => {
    expect(topMinors(categories, history)).toEqual([
      { major: "차량", minor: "주유비" },
      { major: "차량", minor: "정비" },
      { major: "생활", minor: "식비" },
    ])
    expect(topMinors(categories, [], 2)).toEqual([
      { major: "생활", minor: "식비" },
      { major: "생활", minor: "통신" },
    ])
  })
})
