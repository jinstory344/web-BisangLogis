import { timingSafeEqual } from "node:crypto"

import { NextResponse } from "next/server"

import { runSettlementReminders } from "@/lib/telegram/settlement"
import { runDailyTaxReminders } from "@/lib/telegram/tax-invoice"

export const dynamic = "force-dynamic"

/** /api/backup과 같은 방식: Authorization: Bearer BACKUP_TOKEN */
function isAuthorized(request: Request): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "")
  return [process.env.BACKUP_TOKEN, process.env.TAX_REMINDER_TOKEN].some((expected) => {
    if (!expected) return false
    const b = Buffer.from(`Bearer ${expected}`)
    return given.length === b.length && timingSafeEqual(given, b)
  })
}

/**
 * 계산서 저녁 알림 (매일 18시 서울, pg_cron bisang-tax-reminder가 부른다):
 * 첫 알림 · 3일 지난 재알림 · 말일 월 합산 · 8일 10일 기한 안내. 규칙은 planDailyAlerts.
 * 같은 때 월말 정산 알림도 보낸다(말일 거래처 원장 · 15일 기사 입금, runSettlementReminders).
 * 열쇠는 BACKUP_TOKEN 또는 TAX_REMINDER_TOKEN(이 알림 전용, pg_cron은 Supabase Vault에서 꺼내 씀).
 */
export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }
  try {
    const result = await runDailyTaxReminders()
    // 정산 알림이 실패해도 계산서 알림 결과는 그대로 돌려준다
    const settlement = await runSettlementReminders().catch((error) => {
      console.error("settlement reminder failed", error)
      return { sent: 0, failed: true }
    })
    return NextResponse.json({ ok: true, ...result, settlement })
  } catch (error) {
    console.error("tax invoice reminder failed", error)
    return NextResponse.json({ error: "reminder failed" }, { status: 500 })
  }
}
