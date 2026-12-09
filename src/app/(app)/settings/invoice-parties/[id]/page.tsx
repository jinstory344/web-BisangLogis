import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { FormPageHeader } from "@/components/form/form-page-header"
import { INVOICE_PARTY_COLUMNS, invoicePartyToFormValues } from "@/lib/invoice-party"
import { signPartyPhotos } from "@/lib/invoice-party-photos"
import { createClient } from "@/lib/supabase/server"

import { PartyEditPage } from "../party-edit-page"
import { PartyPhotos } from "../party-photos"

export const metadata: Metadata = {
  title: "청구처 사업자 정보 · 비상로지스",
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function EditInvoicePartyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID.test(id)) notFound()
  const supabase = await createClient()
  const { data: party, error } = await supabase
    .from("invoice_parties")
    .select(INVOICE_PARTY_COLUMNS)
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle()
  if (error) throw new Error(`청구처를 못 읽었어요: ${error.message}`)
  if (!party) notFound()
  const photos = await signPartyPhotos(party.photo_paths)

  return (
    <div className="px-4 pb-8 md:p-6">
      <div className="mx-auto flex max-w-lg flex-col gap-4">
        <FormPageHeader title="청구처 고치기" backHref="/settings/invoice-parties" backLabel="목록" />
        <p className="px-1 text-xs text-muted-foreground">
          이름을 바꾸면 매출의 청구처 이름과 같아야(띄어쓰기·(주) 무시) 계산서에 채워져요.
        </p>
        <PartyPhotos partyId={party.id} photos={photos} />
        <PartyEditPage partyId={party.id} partyName={party.name} initial={invoicePartyToFormValues(party)} />
      </div>
    </div>
  )
}
