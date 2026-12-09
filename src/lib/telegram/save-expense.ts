import "server-only"

import { revalidatePath } from "next/cache"

import { EXPENSE_PAYMENT_METHOD_LABELS } from "@/lib/constants/payment-method"
import { insertExpenseWithInstallments } from "@/lib/expense-installment-db"
import { formatLiters } from "@/lib/fuel"
import { formatKRW } from "@/lib/money"
import { createAdminClient } from "@/lib/supabase/admin"
import { callTelegram } from "@/lib/telegram/bot"
import type { ParsedExpense } from "@/lib/telegram/parse-expense"

const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`

/**
 * 지출 한 건 저장(텔레그램): 할부면 달마다 한 줄씩(앱과 같은 함수) → 요약 + [취소](1회차 id — 할부 전체 취소).
 * 성공하면 1회차 id.
 */
export async function saveExpense(chatId: number, expense: ParsedExpense): Promise<string | null> {
  const supabase = createAdminClient()
  const result = await insertExpenseWithInstallments(supabase, {
    expense_date: expense.expense_date,
    category_major: expense.category_major,
    category_minor: expense.category_minor,
    amount: expense.amount,
    payment_method: expense.payment_method,
    installment_months: expense.installment_months,
    card_name: expense.card_name,
    liters: expense.liters,
    // km는 봇 입력 2단계에서
    odometer_km: null,
    vendor: null,
    has_tax_invoice: false,
    memo: expense.memo,
  })
  if ("error" in result) {
    await callTelegram("sendMessage", { chat_id: chatId, text: `⚠️ 저장하지 못했어요: ${result.error}` })
    return null
  }
  revalidatePath("/")
  revalidatePath("/expenses")

  const parts = result.rows
  const last = parts[parts.length - 1]
  const text = [
    `✅ 지출 등록 (${shortDate(expense.expense_date)})`,
    `${expense.category_major} › ${expense.category_minor}`,
    `${formatKRW(expense.amount)} · ${EXPENSE_PAYMENT_METHOD_LABELS[expense.payment_method]}${
      expense.card_name ? ` · ${expense.card_name}` : ""
    }${expense.liters !== null ? ` · ${formatLiters(expense.liters)}` : ""}`,
    parts.length > 1
      ? `할부 ${parts.length}개월: 매달 ${formatKRW(last.amount)} (${shortDate(parts[0].expense_date)}~${shortDate(last.expense_date)})`
      : null,
    expense.memo ? `비고: ${expense.memo}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n")
  await callTelegram("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: { inline_keyboard: [[{ text: "취소", callback_data: `cancel:expenses:${result.ids[0]}` }]] },
  })
  return result.ids[0]
}
