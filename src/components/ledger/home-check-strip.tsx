import { FileText, Wallet } from "lucide-react"
import Link from "next/link"

import { fetchUnpaidSummary } from "@/app/(app)/ledger-data"
import { ALL_PERIOD } from "@/lib/date"
import { formatKRW } from "@/lib/money"
import { createClient } from "@/lib/supabase/server"
import { loadTaxInvoiceData, taxItemsFromData } from "@/lib/tax-invoice-data"

/**
 * HOME "확인할 것" 한 줄: 할 일이 있을 때만 칩이 생기고, 없으면 줄 자체가 없다.
 * 미입금(전체 기간) → 매출 미입금 목록, 계산서 발행할 것 → 계산서 도우미.
 */
export async function HomeCheckStrip({ today }: { today: string }) {
  const supabase = await createClient()
  const [unpaid, pendingTax] = await Promise.all([
    fetchUnpaidSummary(supabase, ALL_PERIOD.from, ALL_PERIOD.to).catch(() => null),
    loadTaxInvoiceData(supabase)
      .then((data) => taxItemsFromData(data, today).filter((i) => i.status === "PENDING").length)
      .catch(() => 0),
  ])

  const showUnpaid = unpaid !== null && unpaid.count > 0
  if (!showUnpaid && pendingTax === 0) return null

  return (
    <nav aria-label="확인할 것" className="flex flex-wrap gap-2 pt-3">
      {showUnpaid ? (
        <Link
          href={`/sales?payment_status=UNPAID&from=${ALL_PERIOD.from}&to=${ALL_PERIOD.to}`}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-destructive/15 px-3 text-xs font-medium text-destructive"
        >
          <Wallet className="size-3.5" aria-hidden />
          미입금 {unpaid.count}건 · {formatKRW(unpaid.supplyAmount)}
        </Link>
      ) : null}
      {pendingTax > 0 ? (
        <Link
          href="/tax-invoices"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-amber-400/15 px-3 text-xs font-medium text-amber-300"
        >
          <FileText className="size-3.5" aria-hidden />
          계산서 발행할 것 {pendingTax}건
        </Link>
      ) : null}
    </nav>
  )
}
