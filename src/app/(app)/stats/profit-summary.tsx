import { profitTextClass } from "@/components/ledger/colors"
import { formatYearMonth, getMonthRange, shiftMonthRange } from "@/lib/date"
import { formatKRW } from "@/lib/money"
import { summarizeProfit } from "@/lib/profit-summary"
import { SUMMARY_TITLE_CLASS } from "@/lib/summary"
import { createClient } from "@/lib/supabase/server"
import { cn } from "@/lib/utils"

type Supabase = Awaited<ReturnType<typeof createClient>>

async function loadMonthProfit(supabase: Supabase, monthFrom: string) {
  const month = getMonthRange(monthFrom)

  const [sales, dispatches, expenses] = await Promise.all([
    supabase
      .from("sales")
      .select("supply_amount, total_amount")
      .is("deleted_at", null)
      .gte("sale_date", month.from)
      .lte("sale_date", month.to),
    supabase
      .from("dispatches")
      .select("fee_amount")
      .is("deleted_at", null)
      .gte("dispatch_date", month.from)
      .lte("dispatch_date", month.to),
    supabase
      .from("expenses")
      .select("amount")
      .is("deleted_at", null)
      .gte("expense_date", month.from)
      .lte("expense_date", month.to),
  ])

  const error = sales.error ?? dispatches.error ?? expenses.error
  if (error) return { error: error.message, summary: null } as const

  return {
    error: null,
    summary: summarizeProfit(sales.data ?? [], dispatches.data ?? [], expenses.data ?? []),
  } as const
}

function signed(amount: number): string {
  return amount > 0 ? `+${formatKRW(amount)}` : formatKRW(amount)
}

/**
 * 통계 "수익" 탭: 그 달 수익 = 매출 합계금액(부가세 포함) + 배차 수수료(부가세 포함) − 지출.
 * 매출은 세금계산서일 때만 세액이 붙어 있는 그대로(total_amount)를 쓰고,
 * 배차 수수료는 부가세 칸이 없어 건마다 10%를 더한다.
 */
export async function ProfitSummary({ from }: { from: string }) {
  const supabase = await createClient()
  const month = getMonthRange(from)
  const previousMonth = shiftMonthRange(from, -1)

  const [current, previous] = await Promise.all([
    loadMonthProfit(supabase, month.from),
    loadMonthProfit(supabase, previousMonth.from),
  ])

  if (current.error !== null) {
    return (
      <p className="text-sm text-destructive">
        수익을 불러오지 못했습니다: {current.error}
      </p>
    )
  }

  const s = current.summary
  const previousProfit = previous.summary ? previous.summary.profit : null
  const diff = previousProfit === null ? null : s.profit - previousProfit

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-md border p-4">
        <p className={SUMMARY_TITLE_CLASS}>{formatYearMonth(month.from)} 수익 (부가세 포함)</p>
        <p className={cn("text-2xl tabular-nums", profitTextClass(s.profit))}>
          {formatKRW(s.profit)}
        </p>
        {previousProfit !== null && diff !== null ? (
          <p className="text-sm text-muted-foreground">
            지난 달 {formatKRW(previousProfit)}
            {diff === 0 ? " · 같음" : ` · ${signed(diff)}`}
          </p>
        ) : null}
      </div>

      <div className="rounded-md border p-4">
        <p className="text-sm font-medium">계산</p>
        <dl className="mt-2 flex flex-col gap-3 text-sm tabular-nums">
          <Line
            label="매출 (부가세 포함)"
            value={formatKRW(s.salesTotal)}
            note={`공급가액 ${formatKRW(s.salesSupply)} + 부가세 ${formatKRW(s.salesVat)}`}
          />
          <Line
            label="＋ 배차 수수료 (부가세 포함)"
            value={formatKRW(s.feeTotal)}
            note={`수수료 ${formatKRW(s.feeSupply)} + 부가세 ${formatKRW(s.feeVat)}`}
          />
          <Line label="－ 지출" value={formatKRW(s.expense)} />
          <div className="flex items-baseline justify-between border-t pt-3">
            <dt className="font-medium">수익</dt>
            <dd className={cn("text-base", profitTextClass(s.profit))}>{formatKRW(s.profit)}</dd>
          </div>
        </dl>
      </div>

      <p className="text-xs text-muted-foreground">
        매출은 세금계산서일 때만 붙은 부가세를 그대로 더하고, 배차 수수료는 건마다 10%를 더해서
        계산합니다. 지출은 입력한 금액 그대로 뺍니다.
      </p>
    </div>
  )
}

function Line({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="font-medium">{value}</dd>
      </div>
      {note ? <p className="mt-0.5 text-xs text-muted-foreground">{note}</p> : null}
    </div>
  )
}
