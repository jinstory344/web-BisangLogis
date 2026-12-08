"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { after } from "next/server"

import { recordAuditLog } from "@/lib/audit/log"
import { getMonthRange } from "@/lib/date"
import {
  pickRecentContacts,
  pickRecentRoutes,
  RECENT_CONTACT_LIMIT,
  RECENT_CONTACT_SCAN_SIZE,
  RECENT_ROUTE_LIMIT,
  RECENT_ROUTE_SCAN_SIZE,
  type RecentRoute,
} from "@/lib/quick-entry"
import { cancelPaidPatch, markPaidPatch } from "@/lib/sales-payment"
import { softDelete } from "@/lib/soft-delete/soft-delete"
import { safeReturnPath } from "@/lib/return-to"
import { createClient } from "@/lib/supabase/server"
import { notifyTaxInvoiceForSale } from "@/lib/telegram/tax-invoice"
import {
  coerceSaleFormData,
  resolveSaleClientId,
  resolveSaleSourceSub,
  saleFormSchema,
} from "@/lib/validations/sales"

/**
 * 매출 전용 서버 액션. 배차(dispatches)와는 완전히 독립된 테이블이므로
 * dispatches/actions.ts를 import하지 않는다 — 한쪽 필드 구성이 바뀌어도
 * 다른 쪽에 영향이 없어야 한다.
 */

/** 7.3 상차지 최근 입력값 자동완성 (sales 기준) */
export async function searchOriginSuggestionsAction(): Promise<string[]> {
  const supabase = await createClient()
  const request = supabase
    .from("sales")
    .select("origin")
    .is("deleted_at", null)
    .order("sale_date", { ascending: false })
    // 최근 1000건에서 서로 다른 값을 모아 돌려주고, 거르기("~로 시작")는 화면에서 한다
    .limit(1000)

  const { data, error } = await request
  if (error) {
    throw new Error(`최근 입력값 조회 실패: ${error.message}`)
  }

  return Array.from(new Set(data.map((row) => row.origin))).slice(0, 300)
}

/** 7.3 하차지 최근 입력값 자동완성 (sales 기준) */
export async function searchDestinationSuggestionsAction(): Promise<string[]> {
  const supabase = await createClient()
  const request = supabase
    .from("sales")
    .select("destination")
    .is("deleted_at", null)
    .order("sale_date", { ascending: false })
    // 최근 1000건에서 서로 다른 값을 모아 돌려주고, 거르기("~로 시작")는 화면에서 한다
    .limit(1000)

  const { data, error } = await request
  if (error) {
    throw new Error(`최근 입력값 조회 실패: ${error.message}`)
  }

  return Array.from(new Set(data.map((row) => row.destination))).slice(0, 300)
}

/** 계산서정보 최근 입력값 자동완성 (sales 기준) */
export async function searchBillingEntityNameSuggestionsAction(): Promise<string[]> {
  const supabase = await createClient()
  const request = supabase
    .from("sales")
    .select("billing_entity_name")
    .is("deleted_at", null)
    .not("billing_entity_name", "is", null)
    .order("sale_date", { ascending: false })
    // 최근 1000건에서 서로 다른 값을 모아 돌려주고, 거르기("~로 시작")는 화면에서 한다
    .limit(1000)

  const { data, error } = await request
  if (error) {
    throw new Error(`최근 입력값 조회 실패: ${error.message}`)
  }

  return Array.from(
    new Set(
      data
        .map((row) => row.billing_entity_name)
        .filter((v): v is string => !!v)
    )
  ).slice(0, 300)
}

/**
 * 새 등록·복사 등록 화면의 "최근 구간" 칩: 최근 등록한(created_at 최신순) 매출에서
 * 서로 다른 상차지 → 하차지 조합을 최대 5개 돌려준다. 삭제된 건은 제외한다.
 */
export async function getRecentSaleRoutesAction(): Promise<RecentRoute[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("sales")
    .select("origin, destination")
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(RECENT_ROUTE_SCAN_SIZE)

  if (error) {
    throw new Error(`최근 구간 조회 실패: ${error.message}`)
  }

  return pickRecentRoutes(data, RECENT_ROUTE_LIMIT)
}

/**
 * 매출 폼 "최근 연락처" 칩: 같은 출처(대분류+소분류)로 등록한 최근 매출에서
 * 서로 다른 연락처를 최대 5개 돌려준다. 삭제된 건은 제외하고, 소분류가 비어 있으면 빈 목록이다.
 * 대분류가 비어 있으면 대분류 없이 저장된 건끼리만 맞춘다.
 * 같은 거래처라도 건마다 담당자가 달라서, 연락처를 자동으로 채우지 않고 칩으로만 제안한다.
 */
export async function getRecentSaleContactsAction(input: {
  sourceMajor: string
  sourceMinor: string
}): Promise<string[]> {
  const sourceMinor = input.sourceMinor.trim()
  if (!sourceMinor) return []

  const sourceMajor = input.sourceMajor.trim()
  const supabase = await createClient()
  let request = supabase
    .from("sales")
    .select("order_contact_phone")
    .is("deleted_at", null)
    .not("order_contact_phone", "is", null)
    .eq("source_minor", sourceMinor)
    .order("created_at", { ascending: false })
    .limit(RECENT_CONTACT_SCAN_SIZE)

  request = sourceMajor
    ? request.eq("source_major", sourceMajor)
    : request.is("source_major", null)

  const { data, error } = await request
  if (error) {
    throw new Error(`최근 연락처 조회 실패: ${error.message}`)
  }

  return pickRecentContacts(data, RECENT_CONTACT_LIMIT)
}

/** 4.3.6 중복 입력 감지: 매출일자+상차지+하차지+공급가액 동일 건 존재 여부 */
export async function checkDuplicateSaleAction(input: {
  saleDate: string
  origin: string
  destination: string
  supplyAmount: number
}): Promise<boolean> {
  const supabase = await createClient()
  const { count, error } = await supabase
    .from("sales")
    .select("id", { count: "exact", head: true })
    .is("deleted_at", null)
    .eq("sale_date", input.saleDate)
    .eq("origin", input.origin)
    .eq("destination", input.destination)
    .eq("supply_amount", input.supplyAmount)

  if (error) {
    throw new Error(`중복 확인 실패: ${error.message}`)
  }

  return (count ?? 0) > 0
}

export interface SaleActionState {
  error: string | null
  /** 같은 날·구간·금액 매출이 이미 있어 저장하지 않았다 — 화면이 확인을 받고 다시 보낸다 */
  duplicate?: boolean
}

/** 저장 전 중복 확인을 건너뛰라는 표시 (사용자가 "그래도 저장"을 눌렀을 때) */
const CONFIRM_DUPLICATE_FIELD = "confirm_duplicate" // 폼(sales-form·dispatch-form)과 같은 이름

/** 3.1~3.3 매출 등록. 부가세/합계는 create_sale RPC가 공급가액으로부터 계산한다. */
export async function createSaleAction(
  _prevState: SaleActionState,
  formData: FormData
): Promise<SaleActionState> {
  const parsed = saleFormSchema.safeParse(
    coerceSaleFormData(Object.fromEntries(formData))
  )
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "입력값을 확인하세요" }
  }

  const values = parsed.data
  const supabase = await createClient()

  // 중복 확인을 저장과 같은 요청 안에서 한다 (전에는 화면이 서버를 한 번 더 오갔다).
  if (formData.get(CONFIRM_DUPLICATE_FIELD) !== "1") {
    const isDuplicate = await checkDuplicateSaleAction({
      saleDate: values.sale_date,
      origin: values.origin,
      destination: values.destination,
      supplyAmount: values.supply_amount,
    })
    if (isDuplicate) return { error: null, duplicate: true }
  }

  const { data: newSaleId, error } = await supabase.rpc("create_sale", {
    p_sale_date: values.sale_date,
    p_origin: values.origin,
    p_destination: values.destination,
    p_supply_amount: values.supply_amount,
    p_is_vat_exempt: values.is_vat_exempt,
    p_payment_method: values.payment_method,
    // 미선택("")은 DB가 빈 문자열을 허용하지 않으므로 null로 정규화한다.
    p_source_major: values.source_major || null,
    p_source_minor: values.source_minor || null,
    p_source_note: values.source_note || null,
    p_memo: values.memo || null,
    p_billing_entity_name: values.billing_entity_name || null,
    p_order_contact_phone: values.order_contact_phone || null,
    p_cargo_note: values.cargo_note || null,
    p_weight_ton: values.weight_ton ?? null,
    p_contact_name: values.contact_name || null,
    p_client_id: resolveSaleClientId(values),
    p_source_sub: resolveSaleSourceSub(values),
  })

  if (error) {
    return { error: `저장 실패: ${error.message}` }
  }

  // 세금계산서 발행할 것이면 텔레그램 알림 — 응답을 보낸 뒤에(저장을 늦추거나 실패시키지 않게)
  if (newSaleId) after(() => notifyTaxInvoiceForSale(newSaleId))

  revalidatePath("/sales")
  revalidatePath("/tax-invoices")
  revalidatePath("/")
  // 등록이 끝나면 장부(홈)로 돌아간다.
  redirect("/")
}

/** 3.7 매출 수정 (update_sale RPC가 부가세 재계산 + 감사 로그를 함께 처리) */
export async function updateSaleAction(
  id: string,
  returnTo: string | null,
  _prevState: SaleActionState,
  formData: FormData
): Promise<SaleActionState> {
  const parsed = saleFormSchema.safeParse(
    coerceSaleFormData(Object.fromEntries(formData))
  )
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "입력값을 확인하세요" }
  }

  const values = parsed.data
  const supabase = await createClient()

  const { error } = await supabase.rpc("update_sale", {
    p_id: id,
    p_sale_date: values.sale_date,
    p_origin: values.origin,
    p_destination: values.destination,
    p_supply_amount: values.supply_amount,
    p_is_vat_exempt: values.is_vat_exempt,
    p_payment_method: values.payment_method,
    p_source_major: values.source_major || null,
    p_source_minor: values.source_minor || null,
    p_source_note: values.source_note || null,
    p_memo: values.memo || null,
    p_billing_entity_name: values.billing_entity_name || null,
    p_order_contact_phone: values.order_contact_phone || null,
    p_cargo_note: values.cargo_note || null,
    p_weight_ton: values.weight_ton ?? null,
    p_contact_name: values.contact_name || null,
    p_client_id: resolveSaleClientId(values),
    p_source_sub: resolveSaleSourceSub(values),
  })

  if (error) {
    return { error: `저장 실패: ${error.message}` }
  }

  revalidatePath("/sales")
  revalidatePath("/tax-invoices")
  // 비상(홈) 화면의 합계·목록·미입금도 바로 바뀌게
  revalidatePath("/")
  revalidatePath(`/sales/${id}`)
  // 저장하면 수정을 시작한 화면으로 돌아간다. 모르면 매출 목록(수정한 매출이 있는 달)으로.
  const back = safeReturnPath(returnTo)
  if (back) redirect(back)
  const { from, to } = getMonthRange(values.sale_date)
  redirect(`/sales?from=${from}&to=${to}`)
}

/** 3.7 매출 삭제 (소프트 삭제 + 이력 로그) */
export async function deleteSaleAction(id: string): Promise<void> {
  const supabase = await createClient()
  await softDelete(supabase, "sales", id)
  revalidatePath("/sales")
  // 비상(홈) 화면의 합계·목록·미입금도 바로 바뀌게
  revalidatePath("/")
}

/** 매출 목록에서 체크박스로 선택한 여러 건을 한 번에 삭제 */
export async function bulkDeleteSalesAction(ids: string[]): Promise<void> {
  if (ids.length === 0) return

  await Promise.all(ids.map((id) => deleteSaleAction(id)))
}

/** 3.6 입금 처리 (개별): 입금완료로 변경하고 입금일을 기록한다 */
export async function markSalePaidAction(
  id: string,
  paidAt: string
): Promise<void> {
  const supabase = await createClient()

  const { data: before, error: fetchError } = await supabase
    .from("sales")
    .select("*")
    .eq("id", id)
    .single()

  if (fetchError || !before) {
    throw new Error("대상 매출을 찾을 수 없습니다")
  }

  const { error } = await supabase
    .from("sales")
    .update(markPaidPatch(paidAt))
    .eq("id", id)

  if (error) {
    throw new Error(`입금 처리 실패: ${error.message}`)
  }

  await recordAuditLog(supabase, {
    tableName: "sales",
    recordId: id,
    action: "UPDATE",
    beforeData: before,
    afterData: { ...before, ...markPaidPatch(paidAt) },
  })

  revalidatePath("/sales")
  // 비상(홈) 화면의 합계·목록·미입금도 바로 바뀌게
  revalidatePath("/")
  revalidatePath(`/sales/${id}`)
}

/** 입금 취소: 실수로 입금 처리했을 때 미입금으로 되돌리고 입금일을 지운다 */
export async function cancelSalePaidAction(id: string): Promise<void> {
  const supabase = await createClient()

  const { data: before, error: fetchError } = await supabase
    .from("sales")
    .select("*")
    .eq("id", id)
    .is("deleted_at", null)
    .single()

  if (fetchError || !before) {
    throw new Error("대상 매출을 찾을 수 없습니다")
  }
  if (before.payment_status !== "PAID") {
    throw new Error("입금완료 상태가 아니라서 취소할 수 없습니다")
  }

  const { error } = await supabase
    .from("sales")
    .update(cancelPaidPatch())
    .eq("id", id)

  if (error) {
    throw new Error(`입금 취소 실패: ${error.message}`)
  }

  await recordAuditLog(supabase, {
    tableName: "sales",
    recordId: id,
    action: "UPDATE",
    beforeData: before,
    afterData: { ...before, ...cancelPaidPatch() },
  })

  revalidatePath("/sales")
  // 비상(홈) 화면의 합계·목록·미입금도 바로 바뀌게
  revalidatePath("/")
  revalidatePath(`/sales/${id}`)
}

/** 3.6 입금 처리 (일괄): 체크박스로 선택한 여러 건을 한 번에 입금완료 처리 */
export async function bulkMarkSalesPaidAction(
  ids: string[],
  paidAt: string
): Promise<void> {
  if (ids.length === 0) return

  await Promise.all(ids.map((id) => markSalePaidAction(id, paidAt)))
}
