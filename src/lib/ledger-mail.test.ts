import { describe, expect, it } from "vitest"

import { ledgerMail } from "./ledger-mail"

describe("ledgerMail", () => {
  it("제목과 본문에 달만 들어간다", () => {
    const mail = ledgerMail("2026-11")
    expect(mail.subject).toBe("[흑룡운수] 2026년 11월 마감원장 발송 건")
    expect(mail.body).toContain("2026년 11월 마감원장 첨부하여 보내드립니다.")
    expect(ledgerMail("2027-01").subject).toBe("[흑룡운수] 2027년 1월 마감원장 발송 건")
  })
})
