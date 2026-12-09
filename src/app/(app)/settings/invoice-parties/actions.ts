"use server"

import { revalidatePath } from "next/cache"

import { recordAuditLog } from "@/lib/audit/log"
import {
  invoicePartyFormSchema,
  invoicePartyFormToRow,
  invoicePartyKey,
  type InvoicePartyFormValues,
} from "@/lib/invoice-party"
import { removePartyPhoto } from "@/lib/invoice-party-photos"
import { createClient } from "@/lib/supabase/server"

/**
 * 청구처 사업자 정보(invoice_parties) 저장·삭제.
 * 거래처와 같은 방식: 표 직접 insert/update + recordAuditLog, 삭제는 soft_delete RPC(감사 로그는 RPC가 남김).
 */

export type InvoicePartyActionResult = { error: string | null; id?: string }

function refresh() {
  revalidatePath("/tax-invoices", "layout")
  revalidatePath("/settings/invoice-parties", "layout")
  revalidatePath("/sales")
  revalidatePath("/")
}

function friendly(error: { code?: string; message: string }): string {
  if (error.code === "23505") return "같은 이름의 청구처가 이미 저장돼 있어요. 설정 › 청구처 사업자 정보에서 확인해 주세요."
  if (error.code === "23514") return "이름이나 칸 길이를 확인해 주세요."
  return `저장하지 못했어요: ${error.message}`
}

/**
 * 저장(새로 / 고치기).
 * - id가 없으면 같은 정규화 이름의 청구처를 먼저 찾아, 있으면 그 행을 고친다(중복 방지).
 * - saleId를 주면(계산서 상세에서 저장) 그 매출의 청구처 이름이 저장한 이름과 다를 때 매출 청구처 이름도 바꾼다
 *   (매출 수정과 같은 감사 기록을 남긴다).
 */
export async function saveInvoicePartyAction(input: {
  id: string | null
  values: InvoicePartyFormValues
  saleId?: string | null
}): Promise<InvoicePartyActionResult> {
  const parsed = invoicePartyFormSchema.safeParse(input.values)
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "입력값을 확인해 주세요" }

  const row = invoicePartyFormToRow(parsed.data)
  const supabase = await createClient()

  let targetId = input.id
  if (!targetId) {
    const { data: existing, error } = await supabase
      .from("invoice_parties")
      .select("id")
      .eq("name_key", invoicePartyKey(row.name))
      .is("deleted_at", null)
      .maybeSingle()
    if (error) return { error: `저장하지 못했어요: ${error.message}` }
    targetId = existing?.id ?? null
  }

  let savedId: string
  if (targetId) {
    const { data: before, error: fetchError } = await supabase
      .from("invoice_parties")
      .select("*")
      .eq("id", targetId)
      .is("deleted_at", null)
      .maybeSingle()
    if (fetchError) return { error: `저장하지 못했어요: ${fetchError.message}` }
    if (!before) return { error: "이미 지운 청구처예요. 목록을 다시 열어 주세요." }

    const { data: after, error } = await supabase
      .from("invoice_parties")
      .update(row)
      .eq("id", targetId)
      .is("deleted_at", null)
      .select("*")
      .single()
    if (error) return { error: friendly(error) }
    await recordAuditLog(supabase, {
      tableName: "invoice_parties",
      recordId: targetId,
      action: "UPDATE",
      beforeData: before,
      afterData: after,
    })
    savedId = targetId
  } else {
    const { data: created, error } = await supabase.from("invoice_parties").insert(row).select("*").single()
    if (error) return { error: friendly(error) }
    await recordAuditLog(supabase, {
      tableName: "invoice_parties",
      recordId: created.id,
      action: "CREATE",
      afterData: created,
    })
    savedId = created.id
  }

  if (input.saleId) {
    const result = await setSaleBillingName(supabase, input.saleId, row.name, { onlyIfDifferentKey: true })
    if (result) return { error: `사업자 정보는 저장했지만 매출 청구처 이름을 못 바꿨어요: ${result}`, id: savedId }
  }

  refresh()
  return { error: null, id: savedId }
}

/** 삭제 (soft_delete RPC가 deleted_at + 감사 로그를 함께 남긴다) */
export async function deleteInvoicePartyAction(id: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { error } = await supabase.rpc("soft_delete", {
    p_table_name: "invoice_parties",
    p_record_id: id,
  })
  if (error) return { error: `지우지 못했어요: ${error.message}` }
  refresh()
  return { error: null }
}

/**
 * 매출의 청구처 이름(billing_entity_name)만 바꾸기. 입금 처리처럼 표 직접 수정 + 감사 기록(UPDATE).
 * 문제가 있으면 오류 문구, 성공하면 null.
 */
async function setSaleBillingName(
  supabase: Awaited<ReturnType<typeof createClient>>,
  saleId: string,
  name: string,
  options: { onlyIfDifferentKey?: boolean } = {}
): Promise<string | null> {
  const { data: before, error: fetchError } = await supabase
    .from("sales")
    .select("*")
    .eq("id", saleId)
    .is("deleted_at", null)
    .maybeSingle()
  if (fetchError) return fetchError.message
  if (!before) return "매출을 찾을 수 없어요"
  if (options.onlyIfDifferentKey && invoicePartyKey(before.billing_entity_name ?? "") === invoicePartyKey(name)) {
    return null
  }
  if ((before.billing_entity_name ?? "") === name) return null

  const { error } = await supabase.from("sales").update({ billing_entity_name: name }).eq("id", saleId)
  if (error) return error.message
  await recordAuditLog(supabase, {
    tableName: "sales",
    recordId: saleId,
    action: "UPDATE",
    beforeData: before,
    afterData: { ...before, billing_entity_name: name },
  })
  return null
}

/** 계산서 상세에서 청구처 이름이 빈 매출에 이름 적기 */
export async function updateSaleBillingNameAction(
  saleId: string,
  name: string
): Promise<{ error: string | null }> {
  const trimmed = name.trim()
  if (!trimmed || invoicePartyKey(trimmed) === "") return { error: "청구처 이름을 적어 주세요" }
  if (trimmed.length > 100) return { error: "이름이 너무 길어요" }
  const supabase = await createClient()
  const error = await setSaleBillingName(supabase, saleId, trimmed)
  if (error) return { error: `저장하지 못했어요: ${error}` }
  refresh()
  revalidatePath(`/sales/${saleId}`)
  return { error: null }
}

/** 붙여 둔 사업자등록증 사진 하나 떼기(저장소 파일도 지움) */
export async function removeInvoicePartyPhotoAction(partyId: string, path: string): Promise<InvoicePartyActionResult> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: "다시 로그인해 주세요" }
  const result = await removePartyPhoto(partyId, path)
  if (result.error) return { error: result.error }
  refresh()
  return { error: null, id: partyId }
}
