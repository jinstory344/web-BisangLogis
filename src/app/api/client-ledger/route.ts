import { loadSettlement } from "@/app/(app)/settlement/data"
import { isMonth, ledgerFileName, ledgerPeriodLabel } from "@/lib/client-ledger"
import { buildClientLedgerXlsx } from "@/lib/client-ledger-excel"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"

const UUID = /^[0-9a-f-]{36}$/i

/**
 * 거래처 원장 엑셀 한 장: /api/client-ledger?client=<거래처 id>&month=2026-11
 * 로그인한 사람만(미들웨어 + 여기서 한 번 더). 파일 이름은 기존 마감원장과 같은 모양(2611_조은푸드_마감원장_육대장.xlsx).
 */
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: auth } = await supabase.auth.getClaims()
  if (process.env.NODE_ENV !== "development" && !auth?.claims) {
    return new Response("로그인이 필요해요", { status: 401 })
  }

  const url = new URL(request.url)
  const clientId = url.searchParams.get("client") ?? ""
  const month = url.searchParams.get("month")
  if (!UUID.test(clientId) || !isMonth(month)) return new Response("거래처·달을 확인해 주세요", { status: 400 })

  try {
    const { ledgers } = await loadSettlement(supabase, month, [clientId])
    const ledger = ledgers[0]
    if (!ledger) return new Response("거래처를 찾지 못했어요", { status: 404 })
    const body = await buildClientLedgerXlsx({
      clientName: ledger.ledgerName,
      bizNo: ledger.bizNo,
      period: ledgerPeriodLabel(month),
      rows: ledger.rows,
      totals: ledger.totals,
    })
    const fileName = ledgerFileName(month, ledger.name)
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "Cache-Control": "no-store",
      },
    })
  } catch (error) {
    console.error("client ledger failed", error)
    return new Response("원장을 만들지 못했어요", { status: 500 })
  }
}
