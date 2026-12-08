import { timingSafeEqual } from "node:crypto"

import { NextResponse } from "next/server"

import { runDailyTaxReminders } from "@/lib/telegram/tax-invoice"

export const dynamic = "force-dynamic"

/** /api/backup과 같은 방식: Authorization: Bearer BACKUP_TOKEN */
function isAuthorized(request: Request): boolean {
  const expected = process.env.BACKUP_TOKEN
  if (!expected) return false
  const given = request.headers.get("authorization") ?? ""
  const a = Buffer.from(given)
  const b = Buffer.from(`Bearer ${expected}`)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * 계산서 아침 알림 (매일 8시 서울, pg_cron bisang-tax-reminder가 부른다):
 * 첫 알림 · 3일 지난 재알림 · 1일 월 합산 · 8일 10일 기한 안내. 규칙은 planDailyAlerts.
 */
export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }
  try {
    const result = await runDailyTaxReminders()
    return NextResponse.json({ ok: true, ...result })
  } catch (error) {
    console.error("tax invoice reminder failed", error)
    return NextResponse.json({ error: "reminder failed" }, { status: 500 })
  }
}
