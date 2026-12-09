/**
 * 청구처 사업자 정보(invoice_parties) — 거래처가 아닌 매출(카톡·지인·24시콜 등)의 계산서 받을 곳.
 * 스키마 계약: _workspace/tax_helper_schema_contract.md "2차".
 */
import { z } from "zod"

import { formatBizNo, normalizeBizNo } from "@/lib/biz-no"
import type { InvoicePartyRow } from "@/lib/supabase/database.types"

/**
 * 청구처 이름 정규화 — DB `public.invoice_party_key(text)`와 정확히 같은 규칙.
 * 1) 공백 문자(스페이스·탭·LF·CR·VT·FF·NBSP·전각 공백·BOM)를 모두 지운다. JS `\s`는 더 넓어서 쓰지 않는다.
 * 2) "(주)", "㈜", "주식회사"를 모두 지운다(반괄호만, 전각 괄호는 그대로).
 * 3) 소문자로.
 */
export function invoicePartyKey(name: string): string {
  return name
    .replace(/[ \t\n\r\v\f 　﻿]/g, "")
    .replaceAll("(주)", "")
    .replaceAll("㈜", "")
    .replaceAll("주식회사", "")
    .toLowerCase()
}

export const INVOICE_PARTY_COLUMNS =
  "id, name, name_key, biz_no, ceo_name, address, biz_type, biz_item, contact_email, photo_paths"

export type TaxInvoiceParty = Pick<
  InvoicePartyRow,
  "id" | "name" | "name_key" | "biz_no" | "ceo_name" | "address" | "biz_type" | "biz_item" | "contact_email" | "photo_paths"
>

/** 계산서에 넣을 받는 곳 정보 (거래처든 청구처든 같은 모양) */
export type TaxPartyInfo = {
  name: string
  biz_no: string | null
  ceo_name: string | null
  address: string | null
  biz_type: string | null
  biz_item: string | null
  contact_email: string | null
}

/**
 * 청구처 사업자 정보 입력 폼. 모두 글자 칸이라 coerce가 필요 없다.
 * 사업자번호는 숫자 10자리(하이픈·공백은 무시)만 받는다. 저장은 000-00-00000 모양으로.
 */
export const invoicePartyFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "이름을 적어 주세요")
    .max(100, "이름이 너무 길어요")
    .refine((v) => invoicePartyKey(v) !== "", "이름을 적어 주세요"),
  biz_no: z
    .string()
    .trim()
    .refine((v) => {
      const d = normalizeBizNo(v)
      return d.length === 0 || d.length === 10
    }, "사업자번호는 숫자 10자리예요"),
  ceo_name: z.string().trim().max(50, "대표자 이름이 너무 길어요"),
  address: z.string().trim().max(300, "주소가 너무 길어요"),
  biz_type: z.string().trim().max(100, "업태가 너무 길어요"),
  biz_item: z.string().trim().max(100, "종목이 너무 길어요"),
  contact_email: z
    .string()
    .trim()
    .max(200, "이메일이 너무 길어요")
    .refine((v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "이메일 모양을 확인해 주세요"),
})

export type InvoicePartyFormValues = z.infer<typeof invoicePartyFormSchema>

export const invoicePartyFormDefaults: InvoicePartyFormValues = {
  name: "",
  biz_no: "",
  ceo_name: "",
  address: "",
  biz_type: "",
  biz_item: "",
  contact_email: "",
}

export function invoicePartyToFormValues(
  row: Pick<TaxInvoiceParty, "name" | "biz_no" | "ceo_name" | "address" | "biz_type" | "biz_item" | "contact_email">
): InvoicePartyFormValues {
  return {
    name: row.name,
    biz_no: row.biz_no ?? "",
    ceo_name: row.ceo_name ?? "",
    address: row.address ?? "",
    biz_type: row.biz_type ?? "",
    biz_item: row.biz_item ?? "",
    contact_email: row.contact_email ?? "",
  }
}

/** 폼 값 → 표에 넣을 값 (빈 칸은 null, 사업자번호는 000-00-00000). name_key는 DB 트리거가 채운다. */
export function invoicePartyFormToRow(values: InvoicePartyFormValues) {
  const bizNo = normalizeBizNo(values.biz_no)
  const orNull = (v: string) => (v.trim() === "" ? null : v.trim())
  return {
    name: values.name.trim(),
    biz_no: bizNo ? formatBizNo(bizNo) : null,
    ceo_name: orNull(values.ceo_name),
    address: orNull(values.address),
    biz_type: orNull(values.biz_type),
    biz_item: orNull(values.biz_item),
    contact_email: orNull(values.contact_email),
  }
}
