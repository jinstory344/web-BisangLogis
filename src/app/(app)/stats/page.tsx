import Link from "next/link"
import { Suspense } from "react"

import { SearchButton } from "@/components/layout/search-button"

import { ListBodyFallback } from "@/components/list/list-body-fallback"
import { MonthSwipe } from "@/components/list/month-swipe"
import { SummaryMonthPicker } from "@/components/list/summary-month-picker"

import { getCurrentMonthRangeInSeoul, getMonthRange } from "@/lib/date"
import { parseAnchorDate } from "@/lib/ledger"
import { cn } from "@/lib/utils"

import { DispatchSummary } from "../dispatches/dispatch-summary"
import { getExpenseCategories } from "../expenses/categories"
import { ExpenseSummary } from "../expenses/expense-summary"
import { SalesSummary } from "../sales/sales-summary"
import { ProfitSummary } from "./profit-summary"

const STAT_TYPES = [
  { value: "sales", label: "매출" },
  { value: "expenses", label: "지출" },
  { value: "dispatches", label: "배차" },
  { value: "profit", label: "수익" },
] as const

type StatType = (typeof STAT_TYPES)[number]["value"]

function parseStatType(raw: string | string[] | undefined): StatType {
  const value = Array.isArray(raw) ? raw[0] : raw
  return STAT_TYPES.some((t) => t.value === value) ? (value as StatType) : "sales"
}

/**
 * 통계(하단 탭): 매출 · 지출 · 배차의 월간 집계와 수익(부가세 포함)을 한곳에서 본다.
 * 머리 오른쪽 달력 아이콘으로 달을 고르고(주소의 from), 이전·다음 달은 좌우로 쓸어 넘긴다.
 */
export default async function StatsPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string | string[]; from?: string | string[] }>
}) {
  const params = await searchParams
  const type = parseStatType(params.type)
  const from = parseAnchorDate(params.from, getCurrentMonthRangeInSeoul().from)
  const month = getMonthRange(from)

  return (
    <div className="px-4 pb-4">
      <div className="mx-auto flex max-w-4xl flex-col gap-3">
        {/* 위에 고정: 제목 + 종류 탭 (비상 화면과 같은 모양) */}
        <div className="sticky top-[var(--sat)] z-30 -mx-4 bg-background px-4 pt-6 md:static md:mx-0 md:px-0 md:pt-0">
          <header className="grid h-10 grid-cols-[2.5rem_1fr_2.5rem] items-center">
            <SearchButton />
            <h1 className="text-center text-xl font-bold tracking-tight">통계</h1>
            {/* 다른 화면처럼 오른쪽 끝 달력 아이콘(안에 달 숫자)으로 달 고르기, 이전·다음 달은 쓸어 넘기기 */}
            <SummaryMonthPicker from={month.from} to={month.to} />
          </header>

          <nav
            aria-label="통계 종류"
            className="-mx-4 mt-3 grid grid-cols-4 border-b px-2 md:mx-0 md:px-0"
          >
            {STAT_TYPES.map((item) => {
              const isActive = item.value === type
              return (
                <Link
                  key={item.value}
                  href={`/stats?type=${item.value}&from=${from}`}
                  // 옆 보기도 미리 받아 두어 누르면 바로 뜨게 한다.
                  prefetch
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "relative flex min-h-9 items-center justify-center px-3 text-sm whitespace-nowrap transition-colors",
                    isActive
                      ? "font-semibold text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {item.label}
                  {isActive ? (
                    <span
                      aria-hidden
                      className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-red-400"
                    />
                  ) : null}
                </Link>
              )
            })}
          </nav>
        </div>

        {/* 제목·달·종류 탭은 바로 보내고, 집계는 데이터를 읽는 대로 채운다(스트리밍) */}
        <Suspense key={`${type}-${from}`} fallback={<ListBodyFallback />}>
          <StatsBody type={type} from={from} />
        </Suspense>
      </div>
    </div>
  )
}

async function StatsBody({ type, from }: { type: StatType; from: string }) {
  return (
    <MonthSwipe>
      {type === "sales" ? (
        <SalesSummary from={from} />
      ) : type === "expenses" ? (
        <ExpenseSummary from={from} categories={(await getExpenseCategories()).tree} />
      ) : type === "dispatches" ? (
        <DispatchSummary from={from} />
      ) : (
        <ProfitSummary from={from} />
      )}
    </MonthSwipe>
  )
}
