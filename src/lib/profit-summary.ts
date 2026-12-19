import { calcVatFromSupply } from "@/lib/money"

export interface ProfitSaleRow {
  supply_amount: number
  /** 세액 포함 합계금액 (세금계산서가 아니면 공급가액과 같다) */
  total_amount: number
}

export interface ProfitDispatchRow {
  fee_amount: number
}

export interface ProfitExpenseRow {
  amount: number
}

export interface ProfitSummary {
  /** 매출 공급가액 합계 */
  salesSupply: number
  /** 매출 부가세 합계 (합계금액 − 공급가액) */
  salesVat: number
  /** 매출 합계금액(부가세 포함) */
  salesTotal: number
  /** 배차 수수료 (부가세 빼고) */
  feeSupply: number
  /** 배차 수수료 부가세 (건마다 10%, 반올림) */
  feeVat: number
  /** 배차 수수료 (부가세 포함) */
  feeTotal: number
  /** 지출 합계 */
  expense: number
  /** 수익 = 매출(부가세 포함) + 배차 수수료(부가세 포함) − 지출 */
  profit: number
}

/**
 * 통계 "수익" 탭 계산.
 * 수익 = 매출 합계금액(부가세 포함) + 배차 수수료(부가세 포함) − 지출.
 * 배차 수수료에는 부가세 칸이 없어서 건마다 10%를 더한다(calcVatFromSupply와 같은 반올림).
 * 지출에는 부가세 구분이 없어 입력한 금액 그대로 뺀다.
 */
export function summarizeProfit(
  sales: readonly ProfitSaleRow[],
  dispatches: readonly ProfitDispatchRow[],
  expenses: readonly ProfitExpenseRow[]
): ProfitSummary {
  let salesSupply = 0
  let salesTotal = 0
  for (const sale of sales) {
    salesSupply += sale.supply_amount
    salesTotal += sale.total_amount
  }

  let feeSupply = 0
  let feeVat = 0
  for (const dispatch of dispatches) {
    if (dispatch.fee_amount <= 0) continue
    feeSupply += dispatch.fee_amount
    feeVat += calcVatFromSupply(dispatch.fee_amount, false).vatAmount
  }
  const feeTotal = feeSupply + feeVat

  const expense = expenses.reduce((sum, row) => sum + row.amount, 0)

  return {
    salesSupply,
    salesVat: salesTotal - salesSupply,
    salesTotal,
    feeSupply,
    feeVat,
    feeTotal,
    expense,
    profit: salesTotal + feeTotal - expense,
  }
}
