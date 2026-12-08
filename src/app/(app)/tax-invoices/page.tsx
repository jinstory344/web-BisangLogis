import { ChevronRight } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"

import { ListPageHead } from "@/components/list/list-page-head"
import { TotalsRow } from "@/components/list/totals-row"
import { formatMonthDay, getTodayInSeoul, toSeoulDate } from "@/lib/date"
import { formatKRW } from "@/lib/money"
import { createClient } from "@/lib/supabase/server"
import {
  buildTaxInvoiceItems,
  itemsForTab,
  parseTaxInvoiceTab,
  TAX_INVOICE_TABS,
  taxItemTitle,
  type TaxInvoiceItem,
  type TaxInvoiceTab,
} from "@/lib/tax-invoice"
import { loadTaxInvoiceData } from "@/lib/tax-invoice-data"
import { cn } from "@/lib/utils"

import { PendingToolbar } from "./pending-toolbar"

export const metadata: Metadata = {
  title: "계산서 · 비상로지스",
}

const md = formatMonthDay

/**
 * 계산서(세금계산서 반자동 발행 도우미): 손택스에 넣을 값을 정리해 보여 주고, 직접 발행한 뒤 [발행함]으로 표시한다.
 * 보기 탭(발행할 것 · 예정 · 발행함) + 합계 + 목록. 줄을 누르면 항목별 [복사]가 있는 상세.
 */
export default async function TaxInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>
}) {
  const tab = parseTaxInvoiceTab((await searchParams).tab)
  const today = getTodayInSeoul()
  const supabase = await createClient()

  let items: TaxInvoiceItem[] = []
  let startDate = ""
  let loadError: string | null = null
  try {
    const data = await loadTaxInvoiceData(supabase)
    startDate = data.startDate
    items = buildTaxInvoiceItems(data.sales, data.clients, { startDate, today })
  } catch (error) {
    loadError = error instanceof Error ? error.message : "알 수 없는 오류"
  }

  const counts = Object.fromEntries(
    TAX_INVOICE_TABS.map((t) => [t.value, items.filter((i) => i.status === t.status).length])
  ) as Record<TaxInvoiceTab, number>
  const shown = itemsForTab(items, tab)
  const total = shown.reduce((sum, item) => sum + item.totalAmount, 0)

  return (
    <div className="mx-auto max-w-3xl px-4 pb-4">
      <div className="flex flex-col gap-3">
        <ListPageHead
          title="계산서"
          viewTabs={
            <nav aria-label="보기" className="-mx-4 grid grid-cols-3 border-b px-2">
              {TAX_INVOICE_TABS.map((t) => {
                const active = t.value === tab
                return (
                  <Link
                    key={t.value}
                    href={t.value === "pending" ? "/tax-invoices" : `/tax-invoices?tab=${t.value}`}
                    replace
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative flex min-h-9 items-center justify-center gap-1 px-3 text-sm whitespace-nowrap",
                      active ? "font-semibold text-foreground" : "text-muted-foreground"
                    )}
                  >
                    {t.label}
                    {counts[t.value] > 0 && t.value !== "issued" ? (
                      <span className={cn("text-xs tabular-nums", t.value === "pending" && "text-destructive")}>
                        {counts[t.value]}
                      </span>
                    ) : null}
                    {active ? (
                      <span aria-hidden className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-red-400" />
                    ) : null}
                  </Link>
                )
              })}
            </nav>
          }
        />

        {loadError ? (
          <p className="text-sm text-destructive">계산서 목록을 불러오지 못했어요: {loadError}</p>
        ) : (
          <>
            <div className="-mt-3">
              <TotalsRow
                size="lg"
                items={[
                  { label: "건수", value: `${shown.length}장` },
                  { label: "합계", value: formatKRW(total) },
                ]}
              />
            </div>

            {tab === "pending" ? (
              <PendingToolbar
                startDate={startDate}
                saleIds={shown.flatMap((item) => item.saleIds)}
                count={shown.length}
              />
            ) : null}

            {shown.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                {tab === "pending"
                  ? "지금 발행할 계산서가 없어요."
                  : tab === "scheduled"
                    ? "예정된 계산서가 없어요."
                    : "발행함으로 표시한 계산서가 없어요."}
              </p>
            ) : (
              <ul className="-mx-4 -mt-3 border-b">
                {shown.map((item) => (
                  <li key={item.key} className="border-t first:border-t-0">
                    <Link
                      href={`/tax-invoices/${item.key}`}
                      className="flex items-center gap-3 px-4 py-2.5 active:bg-muted/60"
                    >
                      <span className="w-11 shrink-0 text-sm tabular-nums text-muted-foreground">
                        {md(item.writeDate)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm leading-snug font-medium break-keep wrap-anywhere">
                          {taxItemTitle(item)}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {item.kind === "SALE" ? item.itemName : `작성일자 말일 (${md(item.writeDate)})`}
                          {item.missingClient ? (
                            <span className="text-destructive"> · 거래처 연결 필요</span>
                          ) : item.missingFields.length > 0 ? (
                            <span className="text-destructive"> · 사업자 정보 빈 칸</span>
                          ) : null}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end">
                        <span className="text-sm font-semibold tabular-nums">{formatKRW(item.totalAmount)}</span>
                        {item.issuedAt ? (
                          <span className="text-xs text-muted-foreground">발행함 {md(toSeoulDate(item.issuedAt))}</span>
                        ) : null}
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  )
}
