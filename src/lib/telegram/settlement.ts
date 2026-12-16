import "server-only"

import { loadSettlement } from "@/app/(app)/settlement/data"
import { isLastDayOfMonth, shiftMonth } from "@/lib/client-ledger"
import { getTodayInSeoul } from "@/lib/date"
import { formatKRW } from "@/lib/money"
import { createAdminClient } from "@/lib/supabase/admin"
import { allowedChatIds, callTelegram } from "@/lib/telegram/bot"

const APP_URL = "https://www.bisang.co"

/**
 * 월말 정산 알림 (저녁 계산서 알림과 같은 때, 매일 18시 서울):
 * - 말일: 이달 거래처 원장 보낼 날 — 거래처별 건수·합계금액
 * - 15일: 지난달 기사 입금할 날 — 아직 체크 안 한 기사·금액
 * 그 밖의 날은 보내지 않는다.
 */
export async function runSettlementReminders(): Promise<{ sent: number }> {
  const today = getTodayInSeoul()
  const day = Number(today.slice(8, 10))
  const lines: string[] = []

  if (isLastDayOfMonth(today)) {
    const month = today.slice(0, 7)
    const { ledgers } = await loadSettlement(createAdminClient(), month)
    if (ledgers.length > 0) {
      lines.push(`📒 ${Number(month.slice(5))}월 거래처 원장 보낼 날이에요`)
      for (const l of ledgers) lines.push(`· ${l.name} ${l.rows.length}건 ${formatKRW(l.totals.total)}`)
      lines.push(`${APP_URL}/settlement?month=${month}`)
    }
  }

  if (day === 15) {
    const month = shiftMonth(today.slice(0, 7), -1)
    const { drivers } = await loadSettlement(createAdminClient(), month)
    const unpaid = drivers.filter((d) => !d.paid)
    if (unpaid.length > 0) {
      if (lines.length > 0) lines.push("")
      const sum = unpaid.reduce((s, d) => s + d.payout, 0)
      lines.push(`💸 ${Number(month.slice(5))}월분 기사 입금할 날이에요 (${unpaid.length}명 ${formatKRW(sum)})`)
      for (const d of unpaid.slice(0, 15)) lines.push(`· ${d.name} ${formatKRW(d.payout)}`)
      if (unpaid.length > 15) lines.push(`· 외 ${unpaid.length - 15}명`)
      lines.push(`${APP_URL}/settlement?month=${month}&tab=drivers`)
    }
  }

  if (lines.length === 0) return { sent: 0 }
  let sent = 0
  for (const chatId of allowedChatIds()) {
    await callTelegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), disable_web_page_preview: true })
    sent += 1
  }
  return { sent }
}
