import { describe, expect, it } from "vitest"

import { invoicePartyFormSchema, invoicePartyFormToRow, invoicePartyKey } from "./invoice-party"

describe("invoicePartyKey (DB invoice_party_key와 같은 결과)", () => {
  it.each([
    ["주식회사 더엠컴퍼니", "더엠컴퍼니"],
    ["(주) 롤랩", "롤랩"],
    [" ㈜ABC  Logis ", "abclogis"],
    ["( 주 )테스트　회사", "테스트회사"],
    ["a b\tc", "abc"],
    ["더엠 컴퍼니(주)", "더엠컴퍼니"],
    [" 가나﻿\r\n", "가나"],
    ["（주）가나", "（주）가나"],
    ["(주)", ""],
  ])("%j → %j", (input, expected) => {
    expect(invoicePartyKey(input)).toBe(expected)
  })
})

describe("청구처 입력 폼", () => {
  const base = { name: "더엠", biz_no: "", ceo_name: "", address: "", biz_type: "", biz_item: "", contact_email: "" }

  it("사업자번호는 10자리(하이픈·공백 무시), 저장은 000-00-00000", () => {
    expect(invoicePartyFormSchema.safeParse({ ...base, biz_no: "123 45 67891" }).success).toBe(true)
    expect(invoicePartyFormSchema.safeParse({ ...base, biz_no: "12345" }).success).toBe(false)
    expect(invoicePartyFormToRow({ ...base, biz_no: "1234567891" }).biz_no).toBe("123-45-67891")
    expect(invoicePartyFormToRow(base).biz_no).toBeNull()
  })

  it("이름이 (주)뿐이면 안 됨, 이메일 모양 확인", () => {
    expect(invoicePartyFormSchema.safeParse({ ...base, name: "(주)" }).success).toBe(false)
    expect(invoicePartyFormSchema.safeParse({ ...base, contact_email: "abc" }).success).toBe(false)
    expect(invoicePartyFormSchema.safeParse({ ...base, contact_email: "a@b.kr" }).success).toBe(true)
  })

  it("빈 칸은 null", () => {
    expect(invoicePartyFormToRow({ ...base, ceo_name: "  " }).ceo_name).toBeNull()
  })
})
