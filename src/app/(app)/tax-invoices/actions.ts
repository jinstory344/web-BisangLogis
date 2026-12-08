"use server"

import { revalidatePath } from "next/cache"

import { recordAuditLog } from "@/lib/audit/log"
import { createClient } from "@/lib/supabase/server"

function refresh() {
  revalidatePath("/tax-invoices", "layout")
  revalidatePath("/sales")
  revalidatePath("/")
}

/**
 * 발행함 표시(true) / 되돌리기(false). RPC가 바뀐 매출마다 감사 기록을 남긴다.
 * 이미 그 상태인 매출은 건너뛰고, 실제로 바뀐 건수를 돌려준다.
 */
export async function setTaxInvoiceIssuedAction(saleIds: string[], issued: boolean): Promise<number> {
  if (saleIds.length === 0) return 0
  const supabase = await createClient()
  const { data, error } = await supabase.rpc("set_sales_tax_invoice_issued", {
    p_sale_ids: saleIds,
    p_issued: issued,
  })
  if (error) throw new Error(`저장하지 못했어요: ${error.message}`)
  refresh()
  return data ?? 0
}

/** 계산서 도우미 시작일 바꾸기 (settings 1행 직접 수정 + 감사 기록) */
export async function updateTaxInvoiceStartDateAction(date: string): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    throw new Error("날짜를 확인해 주세요")
  }
  const supabase = await createClient()
  const { data: before, error: fetchError } = await supabase
    .from("settings")
    .select("*")
    .is("deleted_at", null)
    .order("created_at")
    .limit(1)
    .maybeSingle()
  if (fetchError) throw new Error(`설정을 못 읽었어요: ${fetchError.message}`)

  if (!before) {
    const { data, error } = await supabase
      .from("settings")
      .insert({ tax_invoice_start_date: date })
      .select("id")
      .single()
    if (error) throw new Error(`저장하지 못했어요: ${error.message}`)
    await recordAuditLog(supabase, {
      tableName: "settings",
      recordId: data.id,
      action: "CREATE",
      afterData: { tax_invoice_start_date: date },
    })
  } else {
    const { error } = await supabase
      .from("settings")
      .update({ tax_invoice_start_date: date })
      .eq("id", before.id)
    if (error) throw new Error(`저장하지 못했어요: ${error.message}`)
    await recordAuditLog(supabase, {
      tableName: "settings",
      recordId: before.id,
      action: "UPDATE",
      beforeData: before,
      afterData: { ...before, tax_invoice_start_date: date },
    })
  }
  refresh()
}
