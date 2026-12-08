"use client"

import { zodResolver } from "@hookform/resolvers/zod"
import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { useForm } from "react-hook-form"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { isValidBizNoChecksum, normalizeBizNo } from "@/lib/biz-no"
import { hasAnyBizInfo, parseBizInfoText, type ParsedBizInfo } from "@/lib/biz-info-paste"
import {
  invoicePartyFormSchema,
  invoicePartyKey,
  type InvoicePartyFormValues,
} from "@/lib/invoice-party"

import { saveInvoicePartyAction } from "./actions"

const FIELDS: { name: Exclude<keyof InvoicePartyFormValues, "name">; label: string; placeholder: string; inputMode?: "numeric" | "email" }[] = [
  { name: "biz_no", label: "사업자번호", placeholder: "000-00-00000", inputMode: "numeric" },
  { name: "ceo_name", label: "대표자", placeholder: "대표자 이름" },
  { name: "address", label: "주소", placeholder: "사업장 주소" },
  { name: "biz_type", label: "업태", placeholder: "예: 운수업" },
  { name: "biz_item", label: "종목", placeholder: "예: 화물운송" },
  { name: "contact_email", label: "이메일", placeholder: "계산서 받을 메일", inputMode: "email" },
]

/**
 * 청구처 사업자 정보 넣기·고치기.
 * 큰 칸에 문자로 받은 글을 통째로 붙여 넣으면 칸별로 나눠 채운다 → 칸별로 고친 뒤 [저장].
 *
 * @param saleId 계산서 상세에서 열었을 때 그 매출 — 이름을 바꿔 저장하면 매출 청구처 이름도 같이 바뀐다
 * @param billingName 매출에 적힌 청구처 이름 (이름 칸 기본값, 다르게 저장하면 안내)
 */
export function PartyInfoEditor({
  partyId,
  initial,
  saleId = null,
  billingName = null,
  onDone,
  submitLabel = "저장",
}: {
  partyId: string | null
  initial: InvoicePartyFormValues
  saleId?: string | null
  billingName?: string | null
  onDone?: () => void
  submitLabel?: string
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [pasted, setPasted] = useState("")
  const [parsedName, setParsedName] = useState("")
  const [parseNote, setParseNote] = useState<string | null>(null)

  const form = useForm<InvoicePartyFormValues>({
    resolver: zodResolver(invoicePartyFormSchema),
    defaultValues: initial,
  })

  function applyParsed(info: ParsedBizInfo) {
    if (!hasAnyBizInfo(info)) {
      setParseNote("나눌 수 있는 값을 못 찾았어요. 아래 칸에 직접 적어 주세요.")
      return
    }
    let count = 0
    for (const field of FIELDS) {
      const value = info[field.name]
      if (value) {
        form.setValue(field.name, value, { shouldDirty: true, shouldValidate: true })
        count += 1
      }
    }
    // 상호: 이름 칸과 정규화 이름이 같으면(예: "(주)더엠" ↔ "더엠") 정식 상호로 바꾸고, 다르면 고를 수 있게 보여 준다
    const currentName = form.getValues("name")
    if (info.name) {
      if (!currentName.trim() || invoicePartyKey(info.name) === invoicePartyKey(currentName)) {
        form.setValue("name", info.name, { shouldDirty: true, shouldValidate: true })
        setParsedName("")
      } else {
        setParsedName(info.name)
      }
      count += 1
    } else {
      setParsedName("")
    }
    setParseNote(`${count}칸을 채웠어요. 맞는지 확인해 주세요.`)
  }

  function onSubmit(values: InvoicePartyFormValues) {
    startTransition(async () => {
      const result = await saveInvoicePartyAction({ id: partyId, values, saleId })
      if (result.error) {
        toast.error(result.error)
        return
      }
      toast.success("사업자 정보를 저장했어요")
      onDone?.()
      router.refresh()
    })
  }

  const name = form.watch("name")
  const bizNoDigits = normalizeBizNo(form.watch("biz_no"))
  const nameChangesSale =
    saleId !== null && billingName !== null && name.trim() !== "" && invoicePartyKey(name) !== invoicePartyKey(billingName)

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="biz-info-paste" className="text-sm font-medium">
            받은 글 붙여 넣기
          </label>
          <Textarea
            id="biz-info-paste"
            rows={6}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            onPaste={(e) => {
              const text = e.clipboardData.getData("text")
              // 빈 칸에 붙여 넣으면 바로 나눈다 (이어 붙이면 [칸 나누기]로)
              if (text && pasted.trim() === "") applyParsed(parseBizInfoText(text))
            }}
            placeholder={"문자로 받은 사업자 정보를 통째로 붙여 넣으세요\n예) 상호: 더엠컴퍼니\n사업자번호: 123-45-67890 …"}
            className="min-h-32 text-[15px]"
          />
          <p className="text-xs text-muted-foreground">
            사진이면 사진 속 글자를 길게 눌러 복사해서 붙여 넣으세요.
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pasted.trim() === ""}
              onClick={() => applyParsed(parseBizInfoText(pasted))}
            >
              칸 나누기
            </Button>
            {parseNote ? <span className="text-xs text-muted-foreground">{parseNote}</span> : null}
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-xl border p-3">
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>상호 (청구처 이름)</FormLabel>
                <FormControl>
                  <Input {...field} placeholder="상호" />
                </FormControl>
                {parsedName ? (
                  <button
                    type="button"
                    onClick={() => {
                      form.setValue("name", parsedName, { shouldDirty: true, shouldValidate: true })
                      setParsedName("")
                    }}
                    className="w-fit text-left text-xs text-muted-foreground underline underline-offset-2"
                  >
                    붙여 넣은 글의 상호: {parsedName} — 이 이름으로
                  </button>
                ) : null}
                {nameChangesSale ? (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    저장하면 이 매출의 청구처 이름도 &lsquo;{name.trim()}&rsquo;(으)로 바뀌어요.
                  </p>
                ) : null}
                <FormMessage />
              </FormItem>
            )}
          />
          {FIELDS.map((f) => (
            <FormField
              key={f.name}
              control={form.control}
              name={f.name}
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{f.label}</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder={f.placeholder} inputMode={f.inputMode} />
                  </FormControl>
                  {f.name === "biz_no" && bizNoDigits.length === 10 && !isValidBizNoChecksum(bizNoDigits) ? (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      번호가 맞는지 한 번 더 확인해 주세요. (저장은 돼요)
                    </p>
                  ) : null}
                  <FormMessage />
                </FormItem>
              )}
            />
          ))}
        </div>

        <div className="flex gap-2">
          {onDone ? (
            <Button type="button" variant="ghost" className="h-12 flex-1" onClick={onDone} disabled={isPending}>
              닫기
            </Button>
          ) : null}
          <Button type="submit" className="h-12 flex-[2] text-base" disabled={isPending}>
            {isPending ? "저장 중..." : submitLabel}
          </Button>
        </div>
      </form>
    </Form>
  )
}
