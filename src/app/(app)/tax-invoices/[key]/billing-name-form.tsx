"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { toast } from "sonner"

import { FreeTextCombobox } from "@/components/common/free-text-combobox"
import { Button } from "@/components/ui/button"

import { searchBillingEntityNameSuggestionsAction } from "../../sales/actions"
import { updateSaleBillingNameAction } from "../../settings/invoice-parties/actions"

/** 청구처 이름이 빈 매출: 계산서 받을 곳 이름을 바로 적는다 (매출의 청구처 이름을 고친다) */
export function BillingNameForm({ saleId, orderer }: { saleId: string; orderer: string | null }) {
  const router = useRouter()
  const [name, setName] = useState("")
  const [isPending, startTransition] = useTransition()

  function save() {
    startTransition(async () => {
      const result = await updateSaleBillingNameAction(saleId, name)
      if (result.error) {
        toast.error(result.error)
        return
      }
      toast.success("청구처를 넣었어요")
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-2">
      <FreeTextCombobox
        value={name}
        onChange={setName}
        fetchSuggestions={searchBillingEntityNameSuggestionsAction}
        placeholder="계산서 받을 곳 (업체 이름)"
      />
      {orderer && name.trim() === "" ? (
        <button
          type="button"
          onClick={() => setName(orderer)}
          className="w-fit text-left text-xs text-muted-foreground underline underline-offset-2"
        >
          오더자 이름으로: {orderer}
        </button>
      ) : null}
      <Button type="button" className="h-11" disabled={isPending || name.trim() === ""} onClick={save}>
        {isPending ? "저장 중..." : "청구처 저장"}
      </Button>
    </div>
  )
}
