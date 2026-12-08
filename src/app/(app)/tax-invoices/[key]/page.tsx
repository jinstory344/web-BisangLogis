import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"

import { FormPageHeader } from "@/components/form/form-page-header"
import { formatMonthDay, getMonthRange, getTodayInSeoul, toSeoulDate } from "@/lib/date"
import { formatKRW } from "@/lib/money"
import { createClient } from "@/lib/supabase/server"
import {
  buildTaxInvoiceItems,
  parseTaxKey,
  taxCopyFields,
  taxItemTitle,
  type TaxInvoiceStatus,
} from "@/lib/tax-invoice"
import { loadTaxInvoiceData } from "@/lib/tax-invoice-data"
import { cn } from "@/lib/utils"

import { CopyFieldList } from "./copy-field-list"
import { IssueButton } from "./issue-button"

export const metadata: Metadata = {
  title: "계산서 · 비상로지스",
}

const STATUS_TEXT: Record<TaxInvoiceStatus, { label: string; className: string }> = {
  PENDING: { label: "발행할 것", className: "text-destructive" },
  SCHEDULED: { label: "예정", className: "text-muted-foreground" },
  ISSUED: { label: "발행함", className: "text-muted-foreground" },
}

/** 계산서 상세: 손택스 입력칸마다 [복사], 맨 아래 [발행함] / [되돌리기] */
export default async function TaxInvoiceDetailPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params
  const parsed = parseTaxKey(key)
  if (!parsed) notFound()

  const supabase = await createClient()
  let data: Awaited<ReturnType<typeof loadTaxInvoiceData>>
  try {
    data =
      parsed.kind === "SALE"
        ? await loadTaxInvoiceData(supabase, { saleIds: [parsed.saleId] })
        : await loadTaxInvoiceData(supabase, { clientId: parsed.clientId, ...getMonthRange(`${parsed.month}-01`) })
  } catch (error) {
    return (
      <div className="px-4 pb-8 md:p-6">
        <div className="mx-auto flex max-w-lg flex-col gap-4">
          <FormPageHeader title="계산서" backHref="/tax-invoices" backLabel="목록" />
          <p className="text-sm text-destructive">
            계산서를 불러오지 못했어요: {error instanceof Error ? error.message : "알 수 없는 오류"}
          </p>
        </div>
      </div>
    )
  }
  const today = getTodayInSeoul()
  const item = buildTaxInvoiceItems(data.sales, data.clients, { startDate: data.startDate, today }).find(
    (i) => i.key === key
  )

  return (
    <div className="px-4 pb-8 md:p-6">
      <div className="mx-auto flex max-w-lg flex-col gap-4">
        <FormPageHeader title="계산서" backHref="/tax-invoices" backLabel="목록" />

        {!item ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            계산서 대상이 아니에요. (세금계산서 매출이 아니거나, 시작일 전이거나, 거래처가 &lsquo;발행 안 함&rsquo;이에요)
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <p className={cn("text-sm font-medium", STATUS_TEXT[item.status].className)}>
                {STATUS_TEXT[item.status].label}
                {item.issuedAt ? ` · ${formatMonthDay(toSeoulDate(item.issuedAt))} 표시` : ""}
                {item.status === "SCHEDULED"
                  ? item.kind === "MONTHLY"
                    ? " · 그달이 끝나면 발행"
                    : " · 매출일이 되면 발행"
                  : ""}
              </p>
              <h2 className="text-lg leading-snug font-semibold break-keep">{taxItemTitle(item)}</h2>
            </div>

            {item.missingClient ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
                <p className="font-medium text-destructive">거래처 연결 필요</p>
                <p className="mt-0.5 text-muted-foreground">
                  매출에 거래처를 골라야 사업자 정보가 채워져요.
                </p>
                <Link
                  href={`/sales/${item.saleIds[0]}/edit`}
                  className="mt-2 inline-block font-medium underline underline-offset-2"
                >
                  매출 수정하러 가기
                </Link>
              </div>
            ) : item.missingFields.length > 0 && item.client ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
                <p className="font-medium text-destructive">사업자 정보에 빈 칸이 있어요</p>
                <Link
                  href={`/clients/${item.client.id}/edit`}
                  className="mt-1 inline-block font-medium underline underline-offset-2"
                >
                  거래처 정보 채우기
                </Link>
              </div>
            ) : null}

            <CopyFieldList fields={taxCopyFields(item)} />

            {item.kind === "MONTHLY" ? (
              <section className="flex flex-col gap-1.5">
                <h3 className="px-1 text-[13px] text-muted-foreground">묶인 매출 {item.sales.length}건</h3>
                <ul className="overflow-hidden rounded-xl border bg-card text-sm">
                  {item.sales.map((sale) => (
                    <li key={sale.id} className="flex items-center gap-3 border-b px-4 py-2 last:border-b-0">
                      <span className="w-11 shrink-0 tabular-nums text-muted-foreground">
                        {formatMonthDay(sale.sale_date)}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {sale.origin} → {sale.destination}
                      </span>
                      <span className="shrink-0 tabular-nums">{formatKRW(sale.total_amount)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : (
              <Link
                href={`/sales/${item.saleIds[0]}`}
                className="px-1 text-sm text-muted-foreground underline underline-offset-2"
              >
                매출 보기
              </Link>
            )}

            <IssueButton saleIds={item.saleIds} issued={item.status === "ISSUED"} />
          </>
        )}
      </div>
    </div>
  )
}
