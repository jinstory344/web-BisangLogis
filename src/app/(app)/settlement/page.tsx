import { ChevronLeft, ChevronRight } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"

import { ListPageHead } from "@/components/list/list-page-head"
import { TotalsRow } from "@/components/list/totals-row"
import { ledgerMail } from "@/lib/ledger-mail"
import { defaultSettlementMonth, isMonth, ledgerFileName, shiftMonth } from "@/lib/client-ledger"
import { formatMonthDay, formatYearMonth, getTodayInSeoul } from "@/lib/date"
import { formatKRW } from "@/lib/money"
import { createClient } from "@/lib/supabase/server"
import { cn } from "@/lib/utils"

import { loadSettlement, type Settlement } from "./data"
import { DriverChecklist } from "./driver-checklist"
import { LedgerShare } from "./ledger-share"
import { PlaceName } from "./place-name"

export const metadata: Metadata = {
  title: "월말 정산 · 비상로지스",
}

const TABS = [
  { value: "ledger", label: "거래처 원장" },
  { value: "drivers", label: "기사 입금" },
] as const
type Tab = (typeof TABS)[number]["value"]

function href(month: string, tab: Tab) {
  return `/settlement?month=${month}${tab === "drivers" ? "&tab=drivers" : ""}`
}

/**
 * 월말 정산: 매달 원장 보내는 거래처(조은푸드 육대장·이화수)의
 * ① 거래처 원장 — 그달 배차 목록·합계, 마감원장 양식 엑셀 받기·메일로 보내기 (말일)
 * ② 기사 입금 — 기사별 운임 − 수수료, 입금하면 체크 (15일)
 */
export default async function SettlementPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; tab?: string }>
}) {
  const params = await searchParams
  const month = isMonth(params.month) ? params.month : defaultSettlementMonth(getTodayInSeoul())
  const tab: Tab = params.tab === "drivers" ? "drivers" : "ledger"

  let data: Settlement | null = null
  let loadError: string | null = null
  try {
    data = await loadSettlement(await createClient(), month)
  } catch (error) {
    loadError = error instanceof Error ? error.message : "알 수 없는 오류"
  }

  return (
    <div className="mx-auto max-w-3xl px-4 pb-24">
      <div className="flex flex-col gap-3">
        <ListPageHead
          title="월말 정산"
          titleBarClassName="bg-amber-400"
          viewTabs={
            <nav aria-label="보기" className="-mx-4 grid grid-cols-2 border-b px-2">
              {TABS.map((t) => {
                const active = t.value === tab
                return (
                  <Link
                    key={t.value}
                    href={href(month, t.value)}
                    replace
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative flex min-h-9 items-center justify-center px-3 text-sm whitespace-nowrap",
                      active ? "font-semibold text-foreground" : "text-muted-foreground"
                    )}
                  >
                    {t.label}
                    {active ? (
                      <span aria-hidden className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-amber-400" />
                    ) : null}
                  </Link>
                )
              })}
            </nav>
          }
        />

        <div className="flex items-center justify-center gap-2">
          <Link
            href={href(shiftMonth(month, -1), tab)}
            replace
            aria-label="이전 달"
            className="flex size-10 items-center justify-center text-muted-foreground"
          >
            <ChevronLeft className="size-5" />
          </Link>
          <span className="min-w-28 text-center text-base font-semibold tabular-nums">
            {formatYearMonth(`${month}-01`)}
          </span>
          <Link
            href={href(shiftMonth(month, 1), tab)}
            replace
            aria-label="다음 달"
            className="flex size-10 items-center justify-center text-muted-foreground"
          >
            <ChevronRight className="size-5" />
          </Link>
        </div>

        {loadError || !data ? (
          <p className="text-sm text-destructive">정산을 불러오지 못했어요: {loadError}</p>
        ) : data.ledgers.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">매달 원장을 보내는 거래처가 없어요.</p>
        ) : tab === "ledger" ? (
          <LedgerTab data={data} />
        ) : (
          <DriversTab data={data} />
        )}
      </div>
    </div>
  )
}

function LedgerTab({ data }: { data: Settlement }) {
  const files = data.ledgers.map((l) => ({
    url: `/api/client-ledger?client=${l.clientId}&month=${data.month}`,
    name: ledgerFileName(data.month, l.name),
  }))
  return (
    <>
      <LedgerShare files={files} mail={ledgerMail(data.month)} />
      {data.ledgers.map((ledger) => (
        <section key={ledger.clientId} className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between px-1">
            <h2 className="text-[15px] font-semibold">{ledger.name}</h2>
            <span className="text-xs text-muted-foreground">
              {ledger.ledgerName}
              {ledger.bizNo ? ` · ${ledger.bizNo}` : ""}
            </span>
          </div>
          <div className="overflow-hidden rounded-xl border bg-card">
            {ledger.rows.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">이달 배차가 없어요.</p>
            ) : (
              <ul>
                {ledger.rows.map((row, i) => (
                  <li key={row.id} className="flex items-start gap-2 border-b px-3 py-2 last:border-b-0">
                    <span className="w-5 shrink-0 pt-0.5 text-right text-xs tabular-nums text-muted-foreground">
                      {i + 1}
                    </span>
                    <span className="w-11 shrink-0 pt-0.5 text-sm tabular-nums text-muted-foreground">
                      {formatMonthDay(row.date)}
                    </span>
                    <span className="min-w-0 flex-1 text-sm leading-snug break-keep">
                      <PlaceName raw={row.rawOrigin} display={row.origin} />
                      <span className="text-muted-foreground"> → </span>
                      <PlaceName raw={row.rawDestination} display={row.destination} />
                      <span className="block text-xs text-muted-foreground">
                        {row.pallets != null ? `${row.pallets}파렛` : "파렛 없음"}
                      </span>
                    </span>
                    <span className="shrink-0 pt-0.5 text-sm font-medium tabular-nums">{formatKRW(row.supply)}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="border-t bg-muted/40 px-1 py-2">
              <TotalsRow
                items={[
                  { label: `공급가액 ${ledger.rows.length}건`, value: formatKRW(ledger.totals.supply) },
                  { label: "세액", value: formatKRW(ledger.totals.tax) },
                  { label: "합계금액", value: formatKRW(ledger.totals.total) },
                ]}
              />
            </div>
          </div>
        </section>
      ))}
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        장소 이름을 누르면 원장에 적을 이름을 바꿀 수 있어요(다음 달부터도 그대로). 파렛은 배차의 물량 칸(냉동14p)에서
        가져와요 — 틀리면 배차를 고쳐 주세요.
      </p>
    </>
  )
}

function DriversTab({ data }: { data: Settlement }) {
  const total = data.drivers.reduce((s, d) => s + d.payout, 0)
  const left = data.drivers.filter((d) => !d.paid).reduce((s, d) => s + d.payout, 0)
  const paidCount = data.drivers.filter((d) => d.paid).length
  return (
    <>
      <div className="-mt-1">
        <TotalsRow
          size="lg"
          items={[
            { label: "입금한 기사", value: `${paidCount} / ${data.drivers.length}명` },
            { label: "입금할 돈", value: formatKRW(total) },
            { label: "남은 돈", value: formatKRW(left) },
          ]}
        />
      </div>
      {data.drivers.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">이달 배차가 없어요.</p>
      ) : (
        <DriverChecklist drivers={data.drivers} />
      )}
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        입금할 돈 = 운임 − 수수료 ({data.ledgers.map((l) => l.name).join(" · ")} 배차 합계). 기사 이름 왼쪽 동그라미를
        누르면 입금함으로 표시돼요.
      </p>
    </>
  )
}
