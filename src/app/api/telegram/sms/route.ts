import { NextResponse } from "next/server"

import { getTodayInSeoul } from "@/lib/date"
import { createAdminClient } from "@/lib/supabase/admin"
import { allowedChatIds, safeEqual } from "@/lib/telegram/bot"
import { startDispatchDraft } from "@/lib/telegram/dispatch-draft"
import { hasPlate, parseDriverText } from "@/lib/telegram/driver-text"
import { smsForwardToken } from "@/lib/telegram/sms-forward"

export const dynamic = "force-dynamic"

/** 같은 문자가 두 번 넘어와도(자동화가 겹쳐 실행) 버튼 배차는 한 번만 */
const DUPLICATE_MINUTES = 3

/**
 * 아이폰 단축어가 받은 문자를 넘겨주는 곳. 열쇠(x-bisang-token)가 맞아야 하고,
 * 차량번호가 있는 기사 문자면 텔레그램 대화방에 버튼 배차를 띄운다. 다른 문자는 저장하지도 남기지도 않고 무시한다.
 */
export async function POST(request: Request) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN
  const chatId = Number(allowedChatIds()[0])
  if (!botToken || !Number.isFinite(chatId)) {
    return NextResponse.json({ error: "not configured" }, { status: 500 })
  }

  const raw = await request.text()
  let text = raw
  let bodyToken = ""
  try {
    const json = JSON.parse(raw) as { text?: unknown; token?: unknown }
    if (typeof json.text === "string") text = json.text
    if (typeof json.token === "string") bodyToken = json.token
  } catch {
    // JSON이 아니면 본문 전체가 문자
  }
  const given = request.headers.get("x-bisang-token") ?? bodyToken
  if (!safeEqual(given, smsForwardToken(botToken))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0 || !hasPlate(lines.join("\n"))) return NextResponse.json({ ok: true, skipped: "not driver" })
  const driver = parseDriverText(lines, getTodayInSeoul())
  if (!driver) return NextResponse.json({ ok: true, skipped: "not driver" })

  // 방금 같은 차량으로 시작한 버튼 배차가 있으면 건너뜀
  const supabase = createAdminClient()
  const { data: recent } = await supabase
    .from("telegram_dispatch_drafts")
    .select("data")
    .eq("chat_id", chatId)
    .gte("created_at", new Date(Date.now() - DUPLICATE_MINUTES * 60_000).toISOString())
  const plate = driver.plateNo.replace(/\s/g, "")
  if ((recent ?? []).some((r) => String((r.data as { plateNo?: string }).plateNo ?? "").endsWith(plate.slice(-7)))) {
    return NextResponse.json({ ok: true, skipped: "duplicate" })
  }

  try {
    await startDispatchDraft(chatId, driver)
  } catch (error) {
    console.error("sms forward failed", error)
    return NextResponse.json({ error: "failed" }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
