import { ChevronRight, Plus } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"

import { FormPageHeader } from "@/components/form/form-page-header"
import { getInvoiceParties } from "@/lib/tax-invoice-data"
import { createClient } from "@/lib/supabase/server"
import { getTaxInfoStatus } from "@/lib/client-tax-info"

export const metadata: Metadata = {
  title: "청구처 사업자 정보 · 비상로지스",
}

/**
 * 설정 › 청구처 사업자 정보: 거래처가 아닌 매출(카톡·지인 등)의 계산서 받을 곳.
 * 이름 · 사업자번호 단순 목록, 누르면 고치기·지우기.
 */
export default async function InvoicePartiesPage() {
  const supabase = await createClient()
  let parties: Awaited<ReturnType<typeof getInvoiceParties>> = []
  let loadError: string | null = null
  try {
    parties = await getInvoiceParties(supabase)
  } catch (error) {
    loadError = error instanceof Error ? error.message : "알 수 없는 오류"
  }

  return (
    <div className="px-4 pb-8 md:p-6">
      <div className="mx-auto flex max-w-lg flex-col gap-4">
        <FormPageHeader title="청구처 사업자 정보" backHref="/settings" backLabel="설정" />
        <p className="px-1 text-xs text-muted-foreground">
          거래처가 아닌 매출의 계산서 받을 곳이에요. 계산서 화면에서 붙여 넣으면 여기에 쌓여요.
        </p>

        {loadError ? (
          <p className="text-sm text-destructive">목록을 불러오지 못했어요: {loadError}</p>
        ) : parties.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">아직 저장한 청구처가 없어요.</p>
        ) : (
          <ul className="overflow-hidden rounded-xl border bg-card">
            {parties.map((party) => {
              const incomplete = getTaxInfoStatus(party).level !== "complete"
              return (
                <li key={party.id} className="border-b last:border-b-0">
                  <Link
                    href={`/settings/invoice-parties/${party.id}`}
                    className="flex min-h-12 items-center gap-3 px-4 py-2 active:bg-muted"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px]">{party.name}</span>
                      {incomplete ? <span className="block text-xs text-destructive">빈 칸 있음</span> : null}
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                      {party.biz_no ?? "번호 없음"}
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              )
            })}
          </ul>
        )}

        <Link
          href="/settings/invoice-parties/new"
          className="flex h-11 items-center justify-center gap-1 rounded-lg border text-sm active:bg-muted"
        >
          <Plus className="size-4" />
          새로 넣기
        </Link>
      </div>
    </div>
  )
}
