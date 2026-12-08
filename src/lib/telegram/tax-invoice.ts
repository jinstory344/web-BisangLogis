import "server-only"

import { revalidatePath } from "next/cache"

import { getMonthRange, getTodayInSeoul } from "@/lib/date"
import { createAdminClient } from "@/lib/supabase/admin"
import { allowedChatIds, callTelegram } from "@/lib/telegram/bot"
import {
  buildTaxInvoiceItems,
  MAX_ALERTS_PER_RUN,
  monthlyTaxKey,
  parseTaxCallback,
  planDailyAlerts,
  saleTaxKey,
  shouldNotifyOnSave,
  taxAlertHtml,
  taxCallbackData,
  type TaxAlertKind,
  type TaxInvoiceItem,
} from "@/lib/tax-invoice"
import { loadTaxInvoiceData } from "@/lib/tax-invoice-data"

/**
 * 세금계산서 반자동 발행 도우미의 텔레그램 쪽.
 * - 매출 저장 직후 알림(notifyTaxInvoiceForSale) — 실패해도 매출 저장에는 영향 없음(예외를 던지지 않는다)
 * - 아침 알림(runDailyTaxReminders) — /api/tax-invoice-reminder가 부른다
 * - [발행함]/[되돌리기] 버튼(handleTaxCallback) — /api/telegram 콜백에서 부른다
 */

const APP_URL = "https://www.bisang.co"

type CallbackQuery = {
  id: string
  data?: string
  message?: { chat: { id: number }; message_id: number }
}

function keyboard(item: TaxInvoiceItem, issued: boolean) {
  return {
    inline_keyboard: [
      [
        issued
          ? { text: "되돌리기", callback_data: taxCallbackData(item, true) }
          : { text: "발행함", callback_data: taxCallbackData(item) },
        { text: "앱에서 보기", url: `${APP_URL}/tax-invoices/${item.key}` },
      ],
    ],
  }
}

async function sendAlert(item: TaxInvoiceItem, kind: TaxAlertKind): Promise<boolean> {
  const chats = allowedChatIds()
  if (chats.length === 0) return false
  let ok = false
  for (const chatId of chats) {
    const res = await callTelegram("sendMessage", {
      chat_id: chatId,
      text: taxAlertHtml(item, kind),
      parse_mode: "HTML",
      reply_markup: keyboard(item, false),
    })
    ok = ok || res.ok
  }
  return ok
}

/** 매출 저장 직후: 건별·대기(매출일 ≤ 오늘)·첫 알림 전이면 보내고 notified_at 기록. 절대 throw 하지 않는다. */
export async function notifyTaxInvoiceForSale(saleId: string): Promise<void> {
  try {
    if (!process.env.TELEGRAM_BOT_TOKEN) return
    const supabase = createAdminClient()
    const data = await loadTaxInvoiceData(supabase, { saleIds: [saleId] })
    const items = buildTaxInvoiceItems(data.sales, data.clients, {
      startDate: data.startDate,
      today: getTodayInSeoul(),
    })
    const item = items.find((i) => i.key === saleTaxKey(saleId))
    if (!shouldNotifyOnSave(item)) return
    if (await sendAlert(item!, "new")) {
      await supabase
        .from("sales")
        .update({ tax_invoice_notified_at: new Date().toISOString() })
        .eq("id", saleId)
    }
  } catch (error) {
    console.error("tax invoice notify failed", error)
  }
}

/** 아침 알림. 보낸 건수를 돌려준다. */
export async function runDailyTaxReminders(): Promise<{ sent: number; planned: number }> {
  const supabase = createAdminClient()
  const today = getTodayInSeoul()
  const data = await loadTaxInvoiceData(supabase)
  const items = buildTaxInvoiceItems(data.sales, data.clients, { startDate: data.startDate, today })
  const plan = planDailyAlerts(items, today)

  let sent = 0
  const notified: string[] = []
  const reminded: string[] = []
  for (const { item, kind } of plan.slice(0, MAX_ALERTS_PER_RUN)) {
    if (!(await sendAlert(item, kind))) continue
    sent += 1
    if (kind === "new") notified.push(item.saleIds[0])
    if (kind === "late") reminded.push(item.saleIds[0])
  }
  const now = new Date().toISOString()
  if (notified.length > 0) {
    await supabase.from("sales").update({ tax_invoice_notified_at: now }).in("id", notified)
  }
  if (reminded.length > 0) {
    await supabase.from("sales").update({ tax_invoice_reminded_at: now }).in("id", reminded)
  }

  const rest = plan.length - MAX_ALERTS_PER_RUN
  if (rest > 0) {
    for (const chatId of allowedChatIds()) {
      await callTelegram("sendMessage", {
        chat_id: chatId,
        text: `🧾 계산서 알림이 ${rest}건 더 있어요. 앱 [계산서] 화면에서 봐 주세요.\n${APP_URL}/tax-invoices`,
      })
    }
  }
  return { sent, planned: plan.length }
}

/** 버튼이 가리키는 계산서를 지금 상태로 다시 만든다 */
async function loadItem(target: NonNullable<ReturnType<typeof parseTaxCallback>>) {
  const supabase = createAdminClient()
  const today = getTodayInSeoul()
  if (target.kind === "SALE") {
    const data = await loadTaxInvoiceData(supabase, { saleIds: [target.saleId] })
    const items = buildTaxInvoiceItems(data.sales, data.clients, { startDate: data.startDate, today })
    return items.find((i) => i.key === saleTaxKey(target.saleId)) ?? null
  }
  const { from, to } = getMonthRange(`${target.month}-01`)
  const data = await loadTaxInvoiceData(supabase, { clientId: target.clientId, from, to })
  const items = buildTaxInvoiceItems(data.sales, data.clients, { startDate: data.startDate, today })
  return items.find((i) => i.key === monthlyTaxKey(target.clientId, target.month)) ?? null
}

/** [발행함] / [되돌리기] 버튼 */
export async function handleTaxCallback(query: CallbackQuery): Promise<void> {
  const target = parseTaxCallback(query.data ?? "")
  const message = query.message
  const answer = (text: string, alert = false) =>
    callTelegram("answerCallbackQuery", { callback_query_id: query.id, text, show_alert: alert })
  if (!target || !message) {
    await callTelegram("answerCallbackQuery", { callback_query_id: query.id })
    return
  }
  try {
    const item = await loadItem(target)
    if (!item) {
      await answer("이 계산서를 찾을 수 없어요. 매출이 지워졌거나 대상이 아니에요.", true)
      return
    }
    const supabase = createAdminClient()
    const { error } = await supabase.rpc("set_sales_tax_invoice_issued", {
      p_sale_ids: item.saleIds,
      p_issued: !target.undo,
    })
    if (error) throw new Error(error.message)
    revalidatePath("/tax-invoices")
    revalidatePath("/sales")
    revalidatePath("/")

    const fresh = (await loadItem(target)) ?? item
    const issued = !target.undo
    await callTelegram("editMessageText", {
      chat_id: message.chat.id,
      message_id: message.message_id,
      text: taxAlertHtml(fresh, "new", issued),
      parse_mode: "HTML",
      reply_markup: keyboard(fresh, issued),
    })
    await answer(issued ? "발행함으로 표시했어요" : "되돌렸어요")
  } catch (error) {
    console.error("telegram tax callback failed", error)
    await answer("처리하지 못했어요. 앱 [계산서] 화면에서 해 주세요.", true)
  }
}
