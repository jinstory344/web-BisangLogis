import "server-only"

import { revalidatePath } from "next/cache"

import { PAYMENT_METHOD_LABELS } from "@/lib/constants/payment-method"
import { formatManwon } from "@/lib/memos"
import { formatKRW, isVatExemptForPayment } from "@/lib/money"
import { createAdminClient } from "@/lib/supabase/admin"
import { callTelegram } from "@/lib/telegram/bot"
import { parseDriverText } from "@/lib/telegram/driver-text"
import type { ParsedSale } from "@/lib/telegram/parse-sale"
import { copyMessage } from "@/lib/telegram/save-dispatch"
import { notifyTaxInvoiceForSale } from "@/lib/telegram/tax-invoice"

const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"]

export type MyVehicle = { plateNo: string; driverName: string | null; phone: string | null }

/** 사장님 차량 정보: 메모(업무메모) "내 차량정보"의 차량번호·이름·연락처 */
export async function loadMyVehicle(): Promise<MyVehicle | null> {
  const { data } = await createAdminClient()
    .from("memos")
    .select("title, body")
    .is("deleted_at", null)
    .ilike("title", "%내 차량%")
    .order("created_at", { ascending: false })
    .limit(1)
  const memo = data?.[0]
  if (!memo?.body) return null
  const lines = memo.body
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
  const parsed = parseDriverText(lines, "2000-01-01")
  return parsed ? { plateNo: parsed.plateNo, driverName: parsed.driverName, phone: parsed.phone } : null
}

export function saleSummary(sale: ParsedSale, vat: number, duplicate: boolean): string {
  const source = [sale.source_major, sale.source_sub, sale.source_minor].filter(Boolean).join(" · ")
  return [
    `✅ 매출 등록 (${shortDate(sale.sale_date)})`,
    `${sale.origin} → ${sale.destination}`,
    source
      ? `출처: ${source}${sale.contact_name ? ` · 담당자 ${sale.contact_name}` : ""}${sale.contact_phone ? ` ${sale.contact_phone}` : ""}`
      : null,
    sale.billing_entity_name ? `사업자 정보: ${sale.billing_entity_name}` : null,
    `공급가액 ${sale.supply_amount.toLocaleString("ko-KR")} + 세액 ${vat.toLocaleString("ko-KR")} = ${formatKRW(sale.supply_amount + vat)}`,
    `${PAYMENT_METHOD_LABELS[sale.payment_method]} · 미입금`,
    sale.cargo_note || sale.weight_ton !== null
      ? `물량: ${[sale.cargo_note, sale.weight_ton !== null ? `${sale.weight_ton}톤` : null].filter(Boolean).join(" · ")}`
      : null,
    sale.memo ? `비고: ${sale.memo}` : null,
    duplicate ? "⚠️ 같은 날·같은 구간·같은 금액 매출이 이미 있어요. 실수면 [취소]를 눌러 주세요." : null,
    sale.payment_method === "TAX_INVOICE" && !sale.client_id && !sale.billing_entity_name?.trim()
      ? "⚠️ 청구처가 비어 있어요. 계산서 화면에서 넣어 주세요."
      : null,
  ]
    .filter((line) => line !== null)
    .join("\n")
}

/** 거래처·오더자에게 보낼 글: 배차 거래처 글과 같은 모양(날짜·경로·물량·내 차량·운임) */
export function buildSaleInfo(sale: ParsedSale, me: MyVehicle | null): string {
  const [, m, d] = sale.sale_date.split("-").map(Number)
  const weekday = WEEKDAYS[new Date(`${sale.sale_date}T00:00:00Z`).getUTCDay()]
  return [
    `[${m}월 ${d}일 ${weekday}요일]`,
    `${sale.origin} - ${sale.destination}`,
    [sale.cargo_note, sale.weight_ton ? `${sale.weight_ton}톤` : null].filter(Boolean).join(" "),
    me?.plateNo,
    me?.driverName,
    me?.phone?.replace(/\D/g, ""),
    `운임${formatManwon(sale.supply_amount)}`,
  ]
    .filter(Boolean)
    .join("\n")
}

/**
 * 매출 한 건 저장(텔레그램): 담당자·오더자 번호 채우기 → create_sale → 요약(+[취소]) → 계산서 알림.
 * sendInfo가 있으면 이어서 거래처·오더자에게 보낼 글(내 차량 정보)을 보낸다. 성공하면 매출 id.
 */
export async function saveSale(
  chatId: number,
  sale: ParsedSale,
  sendInfo?: { me: MyVehicle | null; to: string }
): Promise<string | null> {
  const supabase = createAdminClient()

  // 담당자 번호를 안 썼으면 그 거래처에 등록된 같은 이름의 담당자 번호로 채운다(매출 판에서 바로 전화)
  if (sale.client_id && sale.contact_name && !sale.contact_phone) {
    const { data: contacts } = await supabase
      .from("client_contacts")
      .select("name, phone")
      .eq("client_id", sale.client_id)
      .is("deleted_at", null)
    const key = (v: string) => v.replace(/\s/g, "")
    sale.contact_phone = contacts?.find((c) => c.phone && key(c.name) === key(sale.contact_name ?? ""))?.phone ?? null
  }

  // 오더자(카톡·지인 등) 번호를 안 썼으면 같은 출처·같은 오더자의 최근 매출에 적힌 번호로 채운다
  if (!sale.client_id && sale.source_major && sale.source_minor && !sale.contact_phone) {
    const { data: prev } = await supabase
      .from("sales")
      .select("order_contact_phone")
      .is("deleted_at", null)
      .eq("source_major", sale.source_major)
      .eq("source_minor", sale.source_minor)
      .not("order_contact_phone", "is", null)
      .order("sale_date", { ascending: false })
      .limit(1)
    sale.contact_phone = prev?.[0]?.order_contact_phone ?? null
  }

  const { count } = await supabase
    .from("sales")
    .select("id", { count: "exact", head: true })
    .is("deleted_at", null)
    .eq("sale_date", sale.sale_date)
    .eq("origin", sale.origin)
    .eq("destination", sale.destination)
    .eq("supply_amount", sale.supply_amount)

  const isVatExempt = isVatExemptForPayment(sale.payment_method)
  const { data: id, error } = await supabase.rpc("create_sale", {
    p_sale_date: sale.sale_date,
    p_origin: sale.origin,
    p_destination: sale.destination,
    p_supply_amount: sale.supply_amount,
    p_is_vat_exempt: isVatExempt,
    p_payment_method: sale.payment_method,
    p_source_major: sale.source_major,
    p_source_minor: sale.source_minor,
    p_source_note: null,
    p_memo: sale.memo,
    p_billing_entity_name: sale.billing_entity_name,
    p_client_id: sale.client_id,
    p_source_sub: sale.source_sub,
    p_cargo_note: sale.cargo_note,
    p_weight_ton: sale.weight_ton,
    p_contact_name: sale.contact_name,
    p_order_contact_phone: sale.contact_phone,
  })
  if (error || !id) {
    await callTelegram("sendMessage", {
      chat_id: chatId,
      text: `⚠️ 저장하지 못했어요: ${error?.message ?? "알 수 없는 오류"}`,
    })
    return null
  }
  revalidatePath("/")
  revalidatePath("/sales")

  // 세액 계산은 create_sale과 같은 규칙(반올림 10%)
  const vat = isVatExempt ? 0 : Math.floor((sale.supply_amount + 5) / 10)
  await callTelegram("sendMessage", {
    chat_id: chatId,
    text: saleSummary(sale, vat, (count ?? 0) > 0),
    reply_markup: { inline_keyboard: [[{ text: "취소", callback_data: `cancel:sales:${id}` }]] },
  })
  if (sendInfo) {
    await callTelegram("sendMessage", copyMessage(chatId, sendInfo.to, buildSaleInfo(sale, sendInfo.me))).catch((e) =>
      console.error("telegram sale info failed", e)
    )
  }
  // 세금계산서 발행할 것이면 알림(실패해도 등록은 그대로)
  await notifyTaxInvoiceForSale(id)
  return id
}
