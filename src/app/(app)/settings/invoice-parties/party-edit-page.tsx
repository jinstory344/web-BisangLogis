"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import type { InvoicePartyFormValues } from "@/lib/invoice-party"

import { deleteInvoicePartyAction } from "./actions"
import { PartyInfoEditor } from "./party-info-editor"

/** 설정 › 청구처 넣기·고치기 화면 본문: 붙여 넣기 편집 + (고치기면) 맨 아래 [지우기] */
export function PartyEditPage({
  partyId,
  partyName,
  initial,
}: {
  partyId: string | null
  partyName?: string
  initial: InvoicePartyFormValues
}) {
  const router = useRouter()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [isPending, startTransition] = useTransition()

  function remove() {
    if (!partyId) return
    startTransition(async () => {
      const result = await deleteInvoicePartyAction(partyId)
      if (result.error) {
        toast.error(result.error)
        return
      }
      toast.success("지웠어요")
      router.replace("/settings/invoice-parties")
    })
  }

  return (
    <>
      <PartyInfoEditor
        partyId={partyId}
        initial={initial}
        onDone={() => router.push("/settings/invoice-parties")}
      />
      {partyId ? (
        <Button
          type="button"
          variant="ghost"
          className="h-11 text-destructive"
          disabled={isPending}
          onClick={() => setConfirmOpen(true)}
        >
          지우기
        </Button>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>&lsquo;{partyName}&rsquo; 사업자 정보를 지울까요?</AlertDialogTitle>
            <AlertDialogDescription>
              이 청구처 매출은 계산서 화면에서 다시 &lsquo;사업자 정보 입력 필요&rsquo;로 나와요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>그만두기</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>지우기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
