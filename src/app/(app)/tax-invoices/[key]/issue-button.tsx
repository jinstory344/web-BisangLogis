"use client"

import { useRouter } from "next/navigation"
import { useTransition } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"

import { setTaxInvoiceIssuedAction } from "../actions"

/** 맨 아래 [발행함] (손택스로 낸 뒤 누름) / 발행된 건은 [되돌리기] */
export function IssueButton({ saleIds, issued }: { saleIds: string[]; issued: boolean }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  function run() {
    startTransition(async () => {
      try {
        await setTaxInvoiceIssuedAction(saleIds, !issued)
        toast.success(issued ? "발행 전으로 되돌렸어요" : "발행함으로 표시했어요")
        router.refresh()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "저장하지 못했어요")
      }
    })
  }

  return issued ? (
    <Button type="button" variant="ghost" className="h-11 text-muted-foreground" disabled={isPending} onClick={run}>
      되돌리기 (발행 전으로)
    </Button>
  ) : (
    <Button type="button" className="h-12 text-base" disabled={isPending} onClick={run}>
      손택스로 발행했어요 · 발행함
    </Button>
  )
}
