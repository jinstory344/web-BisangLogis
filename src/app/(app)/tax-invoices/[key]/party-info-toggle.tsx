"use client"

import { useState } from "react"

import { Button } from "@/components/ui/button"
import type { InvoicePartyFormValues } from "@/lib/invoice-party"

import { PartyInfoEditor } from "../../settings/invoice-parties/party-info-editor"

/** 계산서 상세의 [사업자 정보 넣기] / [고치기] — 누르면 붙여 넣기 칸이 펼쳐진다 */
export function PartyInfoToggle({
  label,
  partyId,
  initial,
  saleId,
  billingName,
  startOpen = false,
  variant = "default",
}: {
  label: string
  partyId: string | null
  initial: InvoicePartyFormValues
  saleId: string
  billingName: string
  startOpen?: boolean
  variant?: "default" | "outline"
}) {
  const [open, setOpen] = useState(startOpen)
  if (!open) {
    return (
      <Button type="button" variant={variant} className="h-11 w-full" onClick={() => setOpen(true)}>
        {label}
      </Button>
    )
  }
  return (
    <PartyInfoEditor
      partyId={partyId}
      initial={initial}
      saleId={saleId}
      billingName={billingName}
      onDone={() => setOpen(false)}
    />
  )
}
