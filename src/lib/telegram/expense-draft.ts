import "server-only"

import { sortCardNames } from "@/lib/constants/expense-cards"
import { EXPENSE_PAYMENT_METHOD_LABELS } from "@/lib/constants/payment-method"
import { getTodayInSeoul } from "@/lib/date"
import { formatLiters, isFuelCategory } from "@/lib/fuel"
import { createAdminClient } from "@/lib/supabase/admin"
import type { ExpensePaymentMethod } from "@/lib/supabase/database.types"
import { callTelegram, SELECTED } from "@/lib/telegram/bot"
import {
  dayLabel,
  NONE,
  rows,
  shiftDay,
  won,
  type Button,
  type CallbackResult,
  type WebhookReply,
} from "@/lib/telegram/dispatch-draft"
import {
  defaultCard,
  MAX_MONTHS,
  parseAmountWithLiters,
  parseMonthsText,
  rankCards,
  rankCategories,
  topMinors,
  recentAmounts,
  type ExpenseHistoryRow,
} from "@/lib/telegram/expense-suggest"
import { MAX_AMOUNT } from "@/lib/telegram/parse-sale"
import { saveExpense } from "@/lib/telegram/save-expense"

/**
 * 지출 버튼 등록: "ㅈ" 한 글자 → 항목 → 세부 항목 → 금액(숫자, 주유비·요소수는 "8,50" = 8만·50리터)
 * → 결제(기본 카드: 카드 고르기 · 일시불/할부 개월) · 날짜 → [등록].
 * 고르는 중인 내용은 telegram_dispatch_drafts(kind: "expense")에 둔다. 버튼은 "e?:초안번호:번호".
 */

type Step = "quick" | "major" | "minor" | "amount" | "final"

type ExpenseDraft = {
  kind: "expense"
  step: Step
  categories: { major: string; minors: string[] }[]
  /** 첫 화면: 많이 쓴 세부 항목(누르면 대분류는 자동) */
  quick?: { major: string; minor: string }[]
  major: string | null
  minor: string | null
  amounts: number[]
  amount: number | null
  liters: number | null
  payment: ExpensePaymentMethod
  cards: string[]
  card: string | null
  /** 1 = 일시불 */
  months: number
  expenseDate: string
  pickDate: boolean
  /** 자주 안 쓰는 세부 항목·카드까지 다 보이기 */
  moreMinors?: boolean
  moreCards?: boolean
  messageId: number | null
}

type Admin = ReturnType<typeof createAdminClient>

const AWAIT_MINUTES = 30
const DATE_BASE = 50
const DATE_PAST = 7
const DATE_FUTURE = 14
const PAYMENTS: ExpensePaymentMethod[] = ["CARD", "TRANSFER", "CASH"]
const MONTH_BUTTONS = [1, 2, 3, 6, 10, 12]
/** 처음에 보이는 개수(많이 쓴 순) — 나머지는 [더 보기] */
const TOP_MINORS = 6
const TOP_CARDS = 4

async function loadExpenses(supabase: Admin): Promise<ExpenseHistoryRow[]> {
  const since = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10)
  const { data, error } = await supabase
    .from("expenses")
    .select("expense_date, category_major, category_minor, amount, card_name, installment_no, installment_months")
    .is("deleted_at", null)
    .gte("expense_date", since)
    .order("expense_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(3000)
  if (error) throw new Error("지출 기록을 못 읽었습니다")
  return data as ExpenseHistoryRow[]
}

// ───────── 화면 ─────────

function header(d: ExpenseDraft): string[] {
  const lines = ["💸 지출 등록"]
  if (d.major) lines.push(`항목: ${d.major}${d.minor ? ` › ${d.minor}` : ""}`)
  if (d.amount !== null) lines.push(`금액: ${won(d.amount)}${d.liters !== null ? ` · ${formatLiters(d.liters)}` : ""}`)
  return lines
}

function render(id: number, d: ExpenseDraft): { text: string; keyboard: Button[][] } {
  const head = header(d)
  const stop: Button = { text: "그만두기", callback_data: `ex:${id}` }
  const title = (text: string): Button[] => [{ text, callback_data: `ez:${id}` }]
  const check = (on: boolean, text: string) => `${on ? SELECTED : ""}${text}`
  const fuel = d.major && d.minor ? isFuelCategory(d.major, d.minor) : false

  switch (d.step) {
    case "quick": {
      const quick = d.quick ?? []
      // 같은 이름의 세부 항목이 두 대분류에 있으면 대분류를 붙여 구분
      const label = (c: { major: string; minor: string }) =>
        quick.filter((q) => q.minor === c.minor).length > 1 ? `${c.minor}(${c.major})` : c.minor
      return {
        text: [...head, "", "무엇에 썼나요?"].join("\n"),
        keyboard: [
          ...rows(
            quick.map((c, i) => ({ text: label(c), callback_data: `eq:${id}:${i}` })),
            3
          ),
          [{ text: "📂 다른 항목 ▸", callback_data: `eo:${id}` }],
          [stop],
        ],
      }
    }
    case "major":
      return {
        text: [...head, "", "항목을 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            d.categories.map((c, i) => ({ text: c.major, callback_data: `ej:${id}:${i}` })),
            2
          ),
          [{ text: "◂ 자주 쓰는 항목", callback_data: `eb:${id}` }, stop],
        ],
      }
    case "minor": {
      const minors = d.categories.find((c) => c.major === d.major)?.minors ?? []
      const shown = d.moreMinors ? minors : minors.slice(0, TOP_MINORS)
      return {
        text: [...head, "", "세부 항목을 골라 주세요."].join("\n"),
        keyboard: [
          ...rows(
            shown.map((m, i) => ({ text: m, callback_data: `en:${id}:${i}` })),
            3
          ),
          ...(minors.length > TOP_MINORS
            ? [
                [
                  {
                    text: d.moreMinors ? "▴ 접기" : `▾ 더 보기 (${minors.length - TOP_MINORS})`,
                    callback_data: `ev:${id}:0`,
                  },
                ],
              ]
            : []),
          [{ text: "◂ 항목 다시", callback_data: `eo:${id}` }, stop],
        ],
      }
    }
    case "amount":
      return {
        text: [
          ...head,
          "",
          fuel
            ? "💰 금액을 숫자로 보내 주세요. 리터는 쉼표 뒤에: 8,50 → 8만 원·50리터"
            : "💰 금액을 고르거나 숫자로 보내 주세요. 예: 8 → 8만, 15000",
        ].join("\n"),
        keyboard: [
          ...rows(
            d.amounts.map((a, i) => ({ text: won(a), callback_data: `ea:${id}:${i}` })),
            3
          ),
          [{ text: "항목 바꾸기", callback_data: `eb:${id}` }, stop],
        ],
      }
    case "final": {
      const today = getTodayInSeoul()
      const isCard = d.payment === "CARD"
      const payLine = [
        EXPENSE_PAYMENT_METHOD_LABELS[d.payment],
        isCard ? (d.card ?? "카드 이름 없음") : null,
        isCard ? (d.months > 1 ? `할부 ${d.months}개월` : "일시불") : null,
      ]
        .filter(Boolean)
        .join(" · ")
      const summary = [
        ...head,
        `💳 ${payLine}`,
        `📅 ${dayLabel(d.expenseDate)}`,
        "",
        isCard ? "할부 개월 수는 숫자로 보내도 돼요 (2~12). 맞으면 [등록]." : "맞으면 [등록]을 눌러 주세요.",
      ].join("\n")
      if (d.pickDate) {
        const offsets = Array.from({ length: DATE_PAST + DATE_FUTURE + 1 }, (_, i) => i - DATE_PAST)
        return {
          text: summary,
          keyboard: [
            title("📅 날짜"),
            ...rows(
              offsets.map((n) => {
                const date = shiftDay(today, n)
                const label = n === 0 ? `오늘 ${dayLabel(date)}` : n === 1 ? `내일 ${dayLabel(date)}` : dayLabel(date)
                return { text: check(d.expenseDate === date, label), callback_data: `et:${id}:${n + DATE_BASE}` }
              }),
              3
            ),
            [{ text: "◂ 뒤로", callback_data: `ed:${id}` }, stop],
          ],
        }
      }
      const yesterday = shiftDay(today, -1)
      const other = ![yesterday, today, shiftDay(today, 1)].includes(d.expenseDate)
      const monthOther = d.months > 1 && !MONTH_BUTTONS.includes(d.months)
      return {
        text: summary,
        keyboard: [
          title("💳 결제"),
          PAYMENTS.map((p, i) => ({
            text: check(d.payment === p, EXPENSE_PAYMENT_METHOD_LABELS[p]),
            callback_data: `em:${id}:${i}`,
          })),
          ...(isCard
            ? [
                title("카드"),
                ...rows(
                  d.cards
                    .map((c, i) => ({ text: check(d.card === c, c), callback_data: `ec:${id}:${i}`, card: c, i }))
                    // 많이 쓴 카드만 먼저(고른 카드는 늘 보이게), 나머지는 [더 보기]
                    .filter((b) => d.moreCards || b.i < TOP_CARDS || b.card === d.card)
                    .map(({ text, callback_data }) => ({ text, callback_data })),
                  3
                ),
                ...(d.cards.length > TOP_CARDS
                  ? [[{ text: d.moreCards ? "▴ 카드 접기" : "▾ 카드 더 보기", callback_data: `ev:${id}:1` }]]
                  : []),
                title("일시불 · 할부"),
                ...rows(
                  [
                    ...MONTH_BUTTONS.map((m) => ({
                      text: check(d.months === m, m === 1 ? "일시불" : `${m}개월`),
                      callback_data: `ei:${id}:${m}`,
                    })),
                    ...(monthOther
                      ? [{ text: `${SELECTED}${d.months}개월`, callback_data: `ei:${id}:${d.months}` }]
                      : []),
                  ],
                  3
                ),
              ]
            : []),
          title("📅 날짜"),
          [
            { text: check(d.expenseDate === yesterday, "어제"), callback_data: `et:${id}:${DATE_BASE - 1}` },
            { text: check(d.expenseDate === today, "오늘"), callback_data: `et:${id}:${DATE_BASE}` },
            { text: check(d.expenseDate === shiftDay(today, 1), "내일"), callback_data: `et:${id}:${DATE_BASE + 1}` },
            { text: other ? `${SELECTED}${dayLabel(d.expenseDate)}` : "📅 선택", callback_data: `ed:${id}` },
          ],
          [{ text: "✅ 등록하기 ✅", callback_data: `eg:${id}` }],
          [
            { text: "금액 바꾸기", callback_data: `eam:${id}` },
            { text: "항목 바꾸기", callback_data: `eb:${id}` },
          ],
          [stop],
        ],
      }
    }
  }
}

function editReply(chatId: number, id: number, d: ExpenseDraft): WebhookReply {
  const { text, keyboard } = render(id, d)
  return {
    method: "editMessageText",
    chat_id: chatId,
    message_id: d.messageId,
    text,
    reply_markup: { inline_keyboard: keyboard },
  }
}

async function sendNew(chatId: number, id: number, d: ExpenseDraft): Promise<number | null> {
  const { text, keyboard } = render(id, d)
  const res = await callTelegram("sendMessage", { chat_id: chatId, text, reply_markup: { inline_keyboard: keyboard } })
  const json = (await res.json().catch(() => null)) as { result?: { message_id?: number } } | null
  return json?.result?.message_id ?? null
}

async function saveDraft(supabase: Admin, id: number, d: ExpenseDraft) {
  await supabase
    .from("telegram_dispatch_drafts")
    .update({ data: d as unknown as Record<string, unknown>, updated_at: new Date().toISOString() })
    .eq("id", id)
}

// ───────── 단계 ─────────

function pickMinor(d: ExpenseDraft, history: ExpenseHistoryRow[], minor: string) {
  d.minor = minor
  d.amount = null
  d.liters = null
  d.amounts = recentAmounts(history, d.major as string, minor)
  d.card = defaultCard(history, d.cards, d.major as string, minor)
  d.step = "amount"
}

// ───────── 시작 ─────────

export async function startExpenseDraft(chatId: number) {
  const supabase = createAdminClient()
  const [history, catRes, cardRes] = await Promise.all([
    loadExpenses(supabase),
    supabase
      .from("expense_categories")
      .select("major, minor, sort_order")
      .is("deleted_at", null)
      .not("minor", "is", null)
      .order("sort_order"),
    supabase.from("expense_cards").select("name, sort_order, created_at").is("deleted_at", null),
  ])
  if (catRes.error) throw new Error("지출 분류 목록을 못 읽었습니다")
  const categories = rankCategories(
    catRes.data.map((c) => ({ major: c.major, minor: c.minor as string })),
    history
  )
  const d: ExpenseDraft = {
    kind: "expense",
    step: "quick",
    categories,
    quick: topMinors(
      catRes.data.map((c) => ({ major: c.major, minor: c.minor as string })),
      history
    ),
    major: null,
    minor: null,
    amounts: [],
    amount: null,
    liters: null,
    payment: "CARD",
    cards: rankCards(history, sortCardNames(cardRes.data ?? [])),
    card: null,
    months: 1,
    expenseDate: getTodayInSeoul(),
    pickDate: false,
    messageId: null,
  }
  const { data: row, error } = await supabase
    .from("telegram_dispatch_drafts")
    .insert({ chat_id: chatId, data: d as unknown as Record<string, unknown> })
    .select("id")
    .single()
  if (error || !row) throw new Error(`지출 등록을 시작하지 못했습니다: ${error?.message}`)
  d.messageId = await sendNew(chatId, row.id, d)
  await saveDraft(supabase, row.id, d)
}

// ───────── 버튼 ─────────

type Query = { id: string; data?: string; message?: { chat: { id: number }; message_id: number } }

export async function handleExpenseCallback(chatId: number, query: Query): Promise<CallbackResult> {
  const match = (query.data ?? "").match(/^(eq|eo|ej|en|eb|ea|eam|em|ec|ei|et|ed|ev|eg|ex|ez):(\d+)(?::(\d+))?$/)
  if (!match) return NONE
  const [, action, idText, argText] = match
  const id = Number(idText)
  const arg = argText === undefined ? -1 : Number(argText)
  if (action === "ez") return NONE

  const supabase = createAdminClient()
  const { data: row } = await supabase
    .from("telegram_dispatch_drafts")
    .select("data")
    .eq("id", id)
    .eq("chat_id", chatId)
    .maybeSingle()
  if (!row || (row.data as { kind?: string }).kind !== "expense") {
    return {
      reply: query.message
        ? {
            method: "editMessageReplyMarkup",
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: { inline_keyboard: [] },
          }
        : null,
    }
  }
  const d = row.data as unknown as ExpenseDraft
  if (query.message) d.messageId = query.message.message_id

  if (action === "ex") {
    await supabase.from("telegram_dispatch_drafts").delete().eq("id", id)
    return {
      reply:
        d.messageId !== null
          ? {
              method: "editMessageText",
              chat_id: chatId,
              message_id: d.messageId,
              text: "그만뒀어요. 등록하지 않았어요.",
            }
          : null,
    }
  }

  if (action === "eg") {
    if (d.step !== "final" || !d.major || !d.minor || d.amount === null) return NONE
    // 두 번 눌러도 한 건만
    const { data: claimed } = await supabase.from("telegram_dispatch_drafts").delete().eq("id", id).select("id")
    if (!claimed || claimed.length === 0) return NONE
    const isCard = d.payment === "CARD"
    const summary = header(d).concat(
      `💳 ${[EXPENSE_PAYMENT_METHOD_LABELS[d.payment], isCard ? d.card : null, isCard && d.months > 1 ? `할부 ${d.months}개월` : null].filter(Boolean).join(" · ")} · 📅 ${dayLabel(d.expenseDate)}`
    )
    const fuel = isFuelCategory(d.major, d.minor)
    return {
      reply:
        d.messageId !== null
          ? {
              method: "editMessageText",
              chat_id: chatId,
              message_id: d.messageId,
              text: [...summary, "", "⏳ 등록 중…"].join("\n"),
            }
          : null,
      later: async () => {
        const savedId = await saveExpense(chatId, {
          expense_date: d.expenseDate,
          category_major: d.major as string,
          category_minor: d.minor as string,
          amount: d.amount as number,
          payment_method: d.payment,
          installment_months: isCard && d.months > 1 ? d.months : null,
          card_name: isCard ? d.card : null,
          liters: fuel ? d.liters : null,
          memo: null,
        })
        if (d.messageId !== null) {
          await callTelegram("editMessageText", {
            chat_id: chatId,
            message_id: d.messageId,
            text: [...summary, "", savedId ? "✅ 등록했어요 (아래)" : "⚠️ 등록하지 못했어요 (아래 안내)"].join("\n"),
          })
        }
      },
    }
  }

  switch (action) {
    case "eq": {
      const picked = (d.quick ?? [])[arg]
      if (!picked) return NONE
      d.major = picked.major
      pickMinor(d, await loadExpenses(supabase), picked.minor)
      break
    }
    case "eo":
      d.step = "major"
      break
    case "ej": {
      const category = d.categories[arg]
      if (!category) return NONE
      d.major = category.major
      d.minor = null
      d.moreMinors = false
      d.amount = null
      if (category.minors.length === 1) pickMinor(d, await loadExpenses(supabase), category.minors[0])
      else d.step = "minor"
      break
    }
    case "en": {
      const minor = d.categories.find((c) => c.major === d.major)?.minors[arg]
      if (!minor) return NONE
      pickMinor(d, await loadExpenses(supabase), minor)
      break
    }
    case "eb":
      d.major = null
      d.minor = null
      d.amount = null
      d.liters = null
      d.step = d.quick && d.quick.length > 0 ? "quick" : "major"
      break
    case "ea": {
      const amount = d.amounts[arg]
      if (amount === undefined || d.step !== "amount") return NONE
      d.amount = amount
      d.step = "final"
      break
    }
    case "eam":
      d.amount = null
      d.liters = null
      d.step = "amount"
      break
    case "em": {
      const payment = PAYMENTS[arg]
      if (!payment) return NONE
      d.payment = payment
      break
    }
    case "ec": {
      const card = d.cards[arg]
      if (!card) return NONE
      d.card = card
      break
    }
    case "ei":
      if (arg < 1 || arg > MAX_MONTHS) return NONE
      d.months = arg
      break
    case "et": {
      const offset = arg - DATE_BASE
      if (offset < -DATE_PAST || offset > DATE_FUTURE) return NONE
      d.expenseDate = shiftDay(getTodayInSeoul(), offset)
      d.pickDate = false
      break
    }
    case "ed":
      d.pickDate = !d.pickDate
      break
    case "ev":
      if (arg === 0) d.moreMinors = !d.moreMinors
      else d.moreCards = !d.moreCards
      break
  }
  await saveDraft(supabase, id, d)
  return { reply: d.messageId !== null ? editReply(chatId, id, d) : null }
}

// ───────── 글 ─────────

/** 가장 최근 초안이 금액·할부 개월을 기다리는 지출이면 그 글로 이어 간다(30분 안). 처리했으면 true */
export async function handleExpenseText(chatId: number, lines: string[]): Promise<boolean> {
  if (lines.length !== 1) return false
  const supabase = createAdminClient()
  const { data: found } = await supabase
    .from("telegram_dispatch_drafts")
    .select("id, data")
    .eq("chat_id", chatId)
    .gte("updated_at", new Date(Date.now() - AWAIT_MINUTES * 60_000).toISOString())
    .order("updated_at", { ascending: false })
    .limit(1)
  const row = found?.[0]
  const d = row?.data as unknown as ExpenseDraft | undefined
  if (!row || !d || d.kind !== "expense") return false

  const reply = async (text: string) => {
    await callTelegram("sendMessage", { chat_id: chatId, text })
    return true
  }

  if (d.step === "amount") {
    const parsed = parseAmountWithLiters(lines[0])
    if (!parsed) return reply("❓ 금액을 못 읽었어요. 숫자만 보내 주세요. 예: 8 → 8만 (주유는 8,50 → 8만·50리터)")
    if (parsed.amount > MAX_AMOUNT) return reply("⚠️ 금액이 너무 커요. 다시 보내 주세요.")
    d.amount = parsed.amount
    d.liters = d.major && d.minor && isFuelCategory(d.major, d.minor) ? parsed.liters : null
    d.step = "final"
  } else if (d.step === "final" && d.payment === "CARD") {
    // 개월 수가 아니면 다른 글(도움말 등)로 넘긴다
    const months = parseMonthsText(lines[0])
    if (months === null) return false
    if (d.amount !== null && d.amount < months) return reply("⚠️ 할부 금액이 너무 작아요.")
    d.months = months
  } else {
    return false
  }

  const oldMessage = d.messageId
  const [newMessage] = await Promise.all([
    sendNew(chatId, row.id, d),
    oldMessage !== null
      ? callTelegram("editMessageReplyMarkup", {
          chat_id: chatId,
          message_id: oldMessage,
          reply_markup: { inline_keyboard: [] },
        })
      : null,
  ])
  d.messageId = newMessage
  await saveDraft(supabase, row.id, d)
  return true
}
