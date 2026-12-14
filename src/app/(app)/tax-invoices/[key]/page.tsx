import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"

import { FormPageHeader } from "@/components/form/form-page-header"
import { formatMonthDay, getMonthRange, getTodayInSeoul, toSeoulDate } from "@/lib/date"
import { formatKRW } from "@/lib/money"
import { createClient } from "@/lib/supabase/server"
import { invoicePartyFormDefaults, invoicePartyToFormValues } from "@/lib/invoice-party"
import { signPartyPhotos, type PartyPhoto } from "@/lib/invoice-party-photos"
import {
  parseTaxKey,
  taxCopyFields,
  taxItemTitle,
  type TaxInvoiceItem,
  type TaxInvoiceStatus,
} from "@/lib/tax-invoice"
import { loadTaxInvoiceData, taxItemsFromData } from "@/lib/tax-invoice-data"
import { cn } from "@/lib/utils"

import { BillingNameForm } from "./billing-name-form"
import { CopyFieldList } from "./copy-field-list"
import { IssueButton } from "./issue-button"
import { PartyInfoToggle } from "./party-info-toggle"
import { PartyPhotos } from "../../settings/invoice-parties/party-photos"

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
          <div className="pt-6 md:pt-0">
            <FormPageHeader title="계산서" backHref="/tax-invoices" backLabel="목록" barClassName="bg-red-400" />
          </div>
          <p className="text-sm text-destructive">
            계산서를 불러오지 못했어요: {error instanceof Error ? error.message : "알 수 없는 오류"}
          </p>
        </div>
      </div>
    )
  }
  const today = getTodayInSeoul()
  const item = taxItemsFromData(data, today).find((i) => i.key === key)
  const photos = item?.recipient.kind === "PARTY" ? await signPartyPhotos(item.recipient.party.photo_paths) : []

  return (
    <div className="px-4 pb-8 md:p-6">
      <div className="mx-auto flex max-w-lg flex-col gap-4">
        {/* 목록 화면처럼 위에 여백을 두고 고정 — 아이폰 시계줄 밑에서 흐려 보이지 않게 */}
        <div className="sticky top-[var(--sat)] z-30 -mx-4 bg-background px-4 pt-6 pb-1 md:static md:pt-0">
          <FormPageHeader title="계산서" backHref="/tax-invoices" backLabel="목록" barClassName="bg-red-400" />
        </div>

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
                    ? " · 말일에 발행"
                    : " · 매출일이 되면 발행"
                  : ""}
              </p>
              <h2 className="text-lg leading-snug font-semibold break-keep">{taxItemTitle(item)}</h2>
            </div>

            <RecipientSection item={item} photos={photos} />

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

const WARN_BOX = "rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm"

/**
 * 계산서 받을 곳 안내:
 * - 청구처 이름이 비면 바로 적기
 * - 사업자 정보가 없으면 [사업자 정보 넣기](붙여 넣기)
 * - 청구처 사업자 정보로 채웠으면 [고치기]
 * - 거래처(연결·같은 이름) 정보에 빈 칸이 있으면 거래처 수정 링크
 */
function RecipientSection({ item, photos }: { item: TaxInvoiceItem; photos: PartyPhoto[] }) {
  const recipient = item.recipient
  const sale = item.sales[0]

  if (recipient.kind === "NEED_NAME") {
    return (
      <div className={cn(WARN_BOX, "flex flex-col gap-2")}>
        <div>
          <p className="font-medium text-destructive">청구처 입력 필요</p>
          <p className="mt-0.5 text-muted-foreground">계산서를 받을 곳(업체 이름)을 적어 주세요.</p>
        </div>
        <BillingNameForm saleId={sale.id} orderer={sale.source_minor?.trim() || null} />
      </div>
    )
  }

  if (recipient.kind === "NEED_INFO") {
    return (
      <div className={cn(WARN_BOX, "flex flex-col gap-2")}>
        <div>
          <p className="font-medium text-destructive">사업자 정보 입력 필요</p>
          <p className="mt-0.5 text-muted-foreground">
            &lsquo;{recipient.billingName}&rsquo;의 사업자 정보가 없어요. 문자로 받은 정보를 붙여 넣으면 같은 청구처의 다른 매출도 자동으로 채워져요.
          </p>
        </div>
        <PartyInfoToggle
          label="사업자 정보 넣기"
          partyId={null}
          initial={{ ...invoicePartyFormDefaults, name: recipient.billingName }}
          saleId={sale.id}
          billingName={recipient.billingName}
        />
      </div>
    )
  }

  if (recipient.kind === "PARTY") {
    return (
      <div className={cn("flex flex-col gap-2", item.missingFields.length > 0 && cn(WARN_BOX, "gap-2"))}>
        <p className={cn("px-1 text-sm", item.missingFields.length > 0 ? "font-medium text-destructive" : "text-muted-foreground")}>
          {item.missingFields.length > 0
            ? "청구처 사업자 정보에 빈 칸이 있어요"
            : "청구처 사업자 정보로 채웠어요"}
        </p>
        <PartyPhotos partyId={recipient.party.id} photos={photos} />
        <PartyInfoToggle
          label={photos.length > 0 && item.missingFields.length > 0 ? "사진 보고 칸 채우기" : "사업자 정보 고치기"}
          variant="outline"
          partyId={recipient.party.id}
          initial={invoicePartyToFormValues(recipient.party)}
          saleId={sale.id}
          billingName={recipient.billingName}
        />
      </div>
    )
  }

  if (recipient.kind === "CLIENT_NAME") {
    return (
      <div className={item.missingFields.length > 0 ? WARN_BOX : "px-1 text-sm text-muted-foreground"}>
        <p className={item.missingFields.length > 0 ? "font-medium text-destructive" : undefined}>
          {item.missingFields.length > 0
            ? `거래처 '${recipient.client.name}' 사업자 정보에 빈 칸이 있어요`
            : `같은 이름의 거래처 '${recipient.client.name}' 정보로 채웠어요`}
        </p>
        <Link
          href={`/clients/${recipient.client.id}/edit`}
          className="mt-1 inline-block font-medium underline underline-offset-2"
        >
          거래처 정보 {item.missingFields.length > 0 ? "채우기" : "보기"}
        </Link>
      </div>
    )
  }

  // 연결된 거래처
  if (item.missingFields.length === 0) return null
  return (
    <div className={WARN_BOX}>
      <p className="font-medium text-destructive">사업자 정보에 빈 칸이 있어요</p>
      <Link
        href={`/clients/${recipient.client.id}/edit`}
        className="mt-1 inline-block font-medium underline underline-offset-2"
      >
        거래처 정보 채우기
      </Link>
    </div>
  )
}
