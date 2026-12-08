"use client"

import { Check, Copy } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import type { TaxCopyField } from "@/lib/tax-invoice"
import { cn } from "@/lib/utils"

/**
 * 손택스 입력칸 목록: 이름 · 값(화면은 콤마) · [복사](숫자는 콤마·하이픈 없이).
 * 빈 칸(필수)은 빨갛게 "빈 칸"으로 보여 준다.
 */
export function CopyFieldList({ fields }: { fields: TaxCopyField[] }) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  async function copy(field: TaxCopyField) {
    try {
      await navigator.clipboard.writeText(field.copy)
      setCopiedKey(field.key)
      toast.success(`${field.label} 복사했어요`)
    } catch {
      toast.error("복사하지 못했어요. 값을 길게 눌러 복사해 주세요.")
    }
  }

  return (
    <ul className="overflow-hidden rounded-xl border bg-card">
      {fields.map((field) => (
        <li
          key={field.key}
          className={cn(
            "flex min-h-12 items-center gap-3 border-b px-4 py-1.5 last:border-b-0",
            field.missing && "bg-destructive/10"
          )}
        >
          <span className="w-16 shrink-0 text-[13px] text-muted-foreground">{field.label}</span>
          <span
            className={cn(
              "min-w-0 flex-1 text-[15px] break-all select-all",
              ["supply", "vat", "total", "biz_no", "write_date"].includes(field.key) && "tabular-nums",
              field.missing && "text-destructive"
            )}
          >
            {field.display || (field.missing ? "빈 칸" : "-")}
          </span>
          {field.copy ? (
            <button
              type="button"
              onClick={() => copy(field)}
              aria-label={`${field.label} 복사`}
              className="flex h-9 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs active:bg-muted"
            >
              {copiedKey === field.key ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              복사
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
