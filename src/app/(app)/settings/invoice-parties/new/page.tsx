import type { Metadata } from "next"

import { FormPageHeader } from "@/components/form/form-page-header"
import { invoicePartyFormDefaults } from "@/lib/invoice-party"

import { PartyEditPage } from "../party-edit-page"

export const metadata: Metadata = {
  title: "청구처 사업자 정보 · 비상로지스",
}

export default function NewInvoicePartyPage() {
  return (
    <div className="px-4 pb-8 md:p-6">
      <div className="mx-auto flex max-w-lg flex-col gap-4">
        <FormPageHeader title="청구처 넣기" backHref="/settings/invoice-parties" backLabel="목록" />
        <PartyEditPage partyId={null} initial={invoicePartyFormDefaults} />
      </div>
    </div>
  )
}
