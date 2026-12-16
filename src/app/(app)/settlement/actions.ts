"use server"

import { revalidatePath } from "next/cache"

import { recordAuditLog } from "@/lib/audit/log"
import { placeKey } from "@/lib/client-ledger"
import { createClient } from "@/lib/supabase/server"

/**
 * 기사 입금 체크(paid=true) / 풀기(false): 그 기사의 그달 배차 전부에 driver_paid_at을 적거나 지운다.
 * 배차마다 감사 기록을 남긴다.
 */
export async function setDriverPaidAction(dispatchIds: string[], paid: boolean): Promise<void> {
  if (dispatchIds.length === 0 || dispatchIds.length > 500) throw new Error("배차를 확인해 주세요")
  const supabase = await createClient()
  const value = paid ? new Date().toISOString() : null
  const { data, error } = await supabase
    .from("dispatches")
    .update({ driver_paid_at: value })
    .in("id", dispatchIds)
    .is("deleted_at", null)
    .select("id")
  if (error) throw new Error(`저장하지 못했어요: ${error.message}`)
  for (const row of data ?? []) {
    await recordAuditLog(supabase, {
      tableName: "dispatches",
      recordId: row.id,
      action: "UPDATE",
      afterData: { driver_paid_at: value },
    })
  }
  revalidatePath("/settlement")
}

/** 원장 장소 표기 저장. 배차에 적은 그대로(raw)와 같게 적거나 비우면 표기를 지운다(배차 글 그대로 씀). */
export async function setLedgerPlaceNameAction(raw: string, display: string): Promise<void> {
  const key = placeKey(raw)
  const shown = display.trim().replace(/\s+/g, " ")
  if (!key || key.length > 200 || shown.length > 200) throw new Error("장소 이름을 확인해 주세요")
  const supabase = await createClient()
  const { error } =
    !shown || shown === key
      ? await supabase.from("ledger_place_names").delete().eq("raw", key)
      : await supabase.from("ledger_place_names").upsert({ raw: key, display: shown }, { onConflict: "raw" })
  if (error) throw new Error(`저장하지 못했어요: ${error.message}`)
  revalidatePath("/settlement")
}
