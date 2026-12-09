import "server-only"

import { revalidatePath } from "next/cache"

import { recordAuditLog } from "@/lib/audit/log"
import { type ParsedBizInfo } from "@/lib/biz-info-paste"
import { isValidBizNoChecksum, normalizeBizNo } from "@/lib/biz-no"
import { getTodayInSeoul } from "@/lib/date"
import { invoicePartyFormSchema, invoicePartyFormToRow, invoicePartyKey } from "@/lib/invoice-party"
import { createAdminClient } from "@/lib/supabase/admin"
import { callTelegram } from "@/lib/telegram/bot"
import { dayLabel, NONE, shiftDay, won, type CallbackResult } from "@/lib/telegram/dispatch-draft"

/**
 * 사업자 정보 붙여넣기(무료): 오더 준 분이 보낸 사업자 정보 글(또는 아이폰 사진에서 복사한 글)을
 * 봇에 붙여 넣으면 → 칸별로 읽어 보여 주고 → [저장](+ 청구처가 빈 최근 외부 매출에 연결).
 * 앱의 설정 › 청구처 사업자 정보(invoice_parties)와 같은 해석·저장 규칙.
 * 고르는 중인 내용은 telegram_dispatch_drafts(kind: "biz"), 버튼은 "bz:초안:번호" / "bx:초안".
 */

type BizDraft = {
  kind: "biz"
  info: ParsedBizInfo
  sales: { id: string; label: string }[]
}

const NO_SALE = 99
const LABELS: [keyof ParsedBizInfo, string][] = [
  ["name", "상호"],
  ["biz_no", "사업자번호"],
  ["ceo_name", "대표자"],
  ["address", "주소"],
  ["biz_type", "업태"],
  ["biz_item", "종목"],
  ["contact_email", "이메일"],
]

function infoText(info: ParsedBizInfo): string[] {
  const lines = LABELS.map(([key, label]) => `${label}: ${info[key] || "—"}`)
  if (info.biz_no && !isValidBizNoChecksum(normalizeBizNo(info.biz_no))) {
    lines.push("⚠️ 사업자번호가 번호 규칙에 안 맞아요. 한 번 확인해 주세요.")
  }
  return lines
}

/** 사업자 정보 글을 받으면: 읽은 값 + 연결할 매출 버튼 */
export async function startBizInfo(chatId: number, info: ParsedBizInfo) {
  const supabase = createAdminClient()
  if (!info.name) {
    await callTelegram("sendMessage", {
      chat_id: chatId,
      text: [
        "🧾 사업자 정보를 읽었는데 상호가 없어요.",
        ...infoText(info),
        "",
        "상호 줄을 넣어 다시 보내 주세요.",
      ].join("\n"),
    })
    return
  }

  // 청구처를 연결할 매출 후보: 최근 60일, 거래처 아닌 세금계산서 매출 중 청구처가 비었거나 같은 이름인 것
  const since = shiftDay(getTodayInSeoul(), -60)
  const { data: sales } = await supabase
    .from("sales")
    .select("id, sale_date, origin, destination, supply_amount, source_minor, billing_entity_name")
    .is("deleted_at", null)
    .is("client_id", null)
    .eq("payment_method", "TAX_INVOICE")
    .gte("sale_date", since)
    .order("sale_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(40)
  const key = invoicePartyKey(info.name)
  const candidates = (sales ?? [])
    .filter((s) => !s.billing_entity_name?.trim() || invoicePartyKey(s.billing_entity_name) === key)
    .slice(0, 5)
    .map((s) => ({
      id: s.id,
      label:
        `${dayLabel(s.sale_date)} ${s.origin}→${s.destination} ${won(s.supply_amount)}${s.source_minor ? ` ${s.source_minor}` : ""}`.slice(
          0,
          60
        ),
    }))

  const draft: BizDraft = { kind: "biz", info, sales: candidates }
  const { data: row, error } = await supabase
    .from("telegram_dispatch_drafts")
    .insert({ chat_id: chatId, data: draft as unknown as Record<string, unknown> })
    .select("id")
    .single()
  if (error || !row) throw new Error(`사업자 정보를 잠깐 두지 못했습니다: ${error?.message}`)

  await callTelegram("sendMessage", {
    chat_id: chatId,
    text: [
      "🧾 사업자 정보",
      ...infoText(info),
      "",
      candidates.length > 0
        ? "청구처가 빈 매출에 연결할까요? 고르면 저장하면서 그 매출 청구처로 넣어요."
        : "맞으면 [저장]을 눌러 주세요. (설정 › 청구처 사업자 정보)",
    ].join("\n"),
    reply_markup: {
      inline_keyboard: [
        ...candidates.map((s, i) => [{ text: s.label, callback_data: `bz:${row.id}:${i}` }]),
        [{ text: candidates.length > 0 ? "매출 연결 없이 저장" : "✅ 저장", callback_data: `bz:${row.id}:${NO_SALE}` }],
        [{ text: "취소", callback_data: `bx:${row.id}` }],
      ],
    },
  })
}

type Query = { id: string; data?: string; message?: { chat: { id: number }; message_id: number } }

export async function handleBizCallback(chatId: number, query: Query): Promise<CallbackResult> {
  const match = (query.data ?? "").match(/^(bz|bx):(\d+)(?::(\d+))?$/)
  if (!match || !query.message) return NONE
  const [, action, idText, argText] = match
  const id = Number(idText)
  const messageId = query.message.message_id
  const supabase = createAdminClient()

  // 두 번 눌러도 한 번만: 초안을 지우면서 가져온다
  const { data: claimed } = await supabase
    .from("telegram_dispatch_drafts")
    .delete()
    .eq("id", id)
    .eq("chat_id", chatId)
    .select("data")
  const d = claimed?.[0]?.data as unknown as BizDraft | undefined
  const edit = (text: string) => ({ method: "editMessageText", chat_id: chatId, message_id: messageId, text })
  if (!d || d.kind !== "biz") {
    return {
      reply: {
        method: "editMessageReplyMarkup",
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
      },
    }
  }
  if (action === "bx") return { reply: edit("취소했어요. 저장하지 않았어요.") }

  const arg = argText === undefined ? NO_SALE : Number(argText)
  const sale = arg === NO_SALE ? null : (d.sales[arg] ?? null)
  return {
    reply: edit(["🧾 사업자 정보", ...infoText(d.info), "", "⏳ 저장 중…"].join("\n")),
    later: async () => {
      const result = await saveParty(d.info, sale?.id ?? null)
      await callTelegram(
        "editMessageText",
        edit(
          [
            "🧾 사업자 정보",
            ...infoText(d.info),
            "",
            result.error
              ? `⚠️ ${result.error}`
              : `✅ 저장했어요 (${result.updated ? "있던 청구처 고침" : "새 청구처"})${sale ? `\n🔗 연결: ${sale.label}` : ""}`,
          ].join("\n")
        )
      )
    },
  }
}

/** 앱의 saveInvoicePartyAction과 같은 규칙: 같은 이름(정규화)이 있으면 고치고, 없으면 새로. 매출이 있으면 청구처 이름도 */
async function saveParty(
  info: ParsedBizInfo,
  saleId: string | null
): Promise<{ error: string | null; updated?: boolean }> {
  const parsed = invoicePartyFormSchema.safeParse(info)
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "값을 확인해 주세요" }
  const row = invoicePartyFormToRow(parsed.data)
  const supabase = createAdminClient()

  const { data: existing } = await supabase
    .from("invoice_parties")
    .select("*")
    .eq("name_key", invoicePartyKey(row.name))
    .is("deleted_at", null)
    .maybeSingle()

  if (existing) {
    // 이미 있는 칸은 새 글에 값이 있을 때만 바꾼다(빈 칸으로 덮어쓰지 않게)
    const merged = Object.fromEntries(
      Object.entries(row).map(([k, v]) => [k, v ?? (existing as Record<string, unknown>)[k] ?? null])
    ) as typeof row
    const { data: after, error } = await supabase
      .from("invoice_parties")
      .update(merged)
      .eq("id", existing.id)
      .select("*")
      .single()
    if (error) return { error: `저장하지 못했어요: ${error.message}` }
    await recordAuditLog(supabase, {
      tableName: "invoice_parties",
      recordId: existing.id,
      action: "UPDATE",
      beforeData: existing,
      afterData: after,
    })
  } else {
    const { data: created, error } = await supabase.from("invoice_parties").insert(row).select("*").single()
    if (error) {
      return {
        error: error.code === "23505" ? "같은 이름의 청구처가 이미 있어요." : `저장하지 못했어요: ${error.message}`,
      }
    }
    await recordAuditLog(supabase, {
      tableName: "invoice_parties",
      recordId: created.id,
      action: "CREATE",
      afterData: created,
    })
  }

  if (saleId) {
    const { data: before } = await supabase
      .from("sales")
      .select("*")
      .eq("id", saleId)
      .is("deleted_at", null)
      .maybeSingle()
    if (!before) return { error: "사업자 정보는 저장했지만 매출을 못 찾았어요.", updated: Boolean(existing) }
    if ((before.billing_entity_name ?? "") !== row.name) {
      const { error } = await supabase.from("sales").update({ billing_entity_name: row.name }).eq("id", saleId)
      if (error) return { error: `사업자 정보는 저장했지만 매출 청구처를 못 바꿨어요: ${error.message}` }
      await recordAuditLog(supabase, {
        tableName: "sales",
        recordId: saleId,
        action: "UPDATE",
        beforeData: before,
        afterData: { ...before, billing_entity_name: row.name },
      })
    }
  }

  revalidatePath("/tax-invoices", "layout")
  revalidatePath("/settings/invoice-parties", "layout")
  revalidatePath("/sales")
  revalidatePath("/")
  return { error: null, updated: Boolean(existing) }
}
