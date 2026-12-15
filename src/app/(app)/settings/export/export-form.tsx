"use client"

import { ChevronLeft, Download, FileSpreadsheet, Share } from "lucide-react"
import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { toast } from "sonner"

import { PageTitle } from "@/components/layout/page-title"
import { getCurrentMonthRangeInSeoul, getPreviousMonthRangeInSeoul, getTodayInSeoul } from "@/lib/date"
import { DATED_KINDS, EXPORT_KINDS, exportFileName, type ExportKind } from "@/lib/excel-export"
import { TRASH_KIND_TAG } from "@/lib/trash"
import { cn } from "@/lib/utils"

import { exportCountsAction } from "./actions"

type PeriodKey = "month" | "prevMonth" | "year" | "prevYear" | "all" | "custom"
const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: "month", label: "이번 달" },
  { key: "prevMonth", label: "지난달" },
  { key: "year", label: "올해" },
  { key: "prevYear", label: "작년" },
  { key: "all", label: "전체" },
  { key: "custom", label: "날짜 선택" },
]

function rangeOf(key: PeriodKey, custom: { from: string; to: string }): { from: string; to: string } | null {
  const year = Number(getTodayInSeoul().slice(0, 4))
  switch (key) {
    case "month":
      return getCurrentMonthRangeInSeoul()
    case "prevMonth":
      return getPreviousMonthRangeInSeoul()
    case "year":
      return { from: `${year}-01-01`, to: `${year}-12-31` }
    case "prevYear":
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` }
    case "all":
      return null
    case "custom":
      return custom.from && custom.to && custom.from <= custom.to ? custom : null
  }
}

/**
 * 엑셀 내보내기 (사용자 고른 흐름): 무엇을(매출·지출·배차·거래처·차량) · 기간 → [엑셀 파일 만들기]
 * → 폰은 공유창(카톡·메일·파일에 저장), 컴퓨터는 바로 내려받기. 만든 뒤엔 [저장하기]·[공유하기] 버튼이 남는다.
 */
export function ExportForm({ initialCounts }: { initialCounts: Record<ExportKind, number> }) {
  const router = useRouter()
  const [kinds, setKinds] = useState<Set<ExportKind>>(new Set(EXPORT_KINDS.map((k) => k.value)))
  const [periodKey, setPeriodKey] = useState<PeriodKey>("month")
  const today = getTodayInSeoul()
  const [custom, setCustom] = useState({ from: `${today.slice(0, 8)}01`, to: today })
  const [counts, setCounts] = useState(initialCounts)
  const [isCounting, startCounting] = useTransition()
  const [isMaking, setIsMaking] = useState(false)
  // 만든 파일: 아래에 [저장하기]·[공유하기] 버튼을 띄워 다시 저장·공유할 수 있게
  const [readyFile, setReadyFile] = useState<File | null>(null)

  /** 폰(손가락 화면)만 공유창을 먼저 띄운다. 컴퓨터는 공유창이 '다른 이름으로 저장'이 아니라서 바로 저장 */
  function isTouchDevice() {
    return typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches
  }

  function canShareFile(file: File) {
    return typeof navigator !== "undefined" && !!navigator.canShare?.({ files: [file] })
  }

  async function share(file: File) {
    try {
      await navigator.share({ files: [file], title: file.name })
    } catch (err) {
      if (err instanceof DOMException && (err.name === "AbortError" || err.name === "NotAllowedError")) return
      toast.error("공유하지 못했어요")
    }
  }

  /** 내려받기 폴더로 바로 저장 */
  function download(file: File) {
    const url = URL.createObjectURL(file)
    const a = document.createElement("a")
    a.href = url
    a.download = file.name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  /** [저장하기]: 크롬·엣지는 '다른 이름으로 저장' 창, 나머지는 내려받기 */
  async function saveAs(file: File) {
    const picker = (
      window as unknown as {
        showSaveFilePicker?: (opts: unknown) => Promise<{
          createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>
        }>
      }
    ).showSaveFilePicker
    if (!picker) {
      download(file)
      toast.success(`${file.name} 내려받았어요`)
      return
    }
    try {
      const handle = await picker({
        suggestedName: file.name,
        types: [
          {
            description: "엑셀 파일",
            accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"] },
          },
        ],
      })
      const writable = await handle.createWritable()
      await writable.write(file)
      await writable.close()
      toast.success(`${file.name} 저장했어요`)
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return
      download(file)
      toast.success(`${file.name} 내려받았어요`)
    }
  }

  const period = rangeOf(periodKey, custom)
  const fileName = exportFileName(period?.from ?? null, period?.to ?? null)
  const chosen = EXPORT_KINDS.filter((k) => kinds.has(k.value))

  function changePeriod(key: PeriodKey, nextCustom = custom) {
    setPeriodKey(key)
    const next = rangeOf(key, nextCustom)
    if (key === "custom" && !next) return
    startCounting(async () => setCounts(await exportCountsAction(next)))
  }

  async function make() {
    if (chosen.length === 0) return
    setIsMaking(true)
    try {
      const params = new URLSearchParams({ kinds: chosen.map((k) => k.value).join(",") })
      if (period) {
        params.set("from", period.from)
        params.set("to", period.to)
      }
      const res = await fetch(`/api/export?${params}`)
      if (!res.ok) throw new Error(await res.text())
      const blob = await res.blob()
      const file = new File([blob], fileName, { type: blob.type })
      setReadyFile(file)
      if (isTouchDevice() && canShareFile(file)) {
        // 폰: 공유창(카톡·메일·파일에 저장). 막히면 아래 [공유하기]를 누르면 된다
        await share(file)
      } else {
        // 컴퓨터: 바로 내려받기 + 아래 [다른 이름으로 저장] 버튼
        download(file)
        toast.success(`${fileName} 내려받았어요`)
      }
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "엑셀 파일을 만들지 못했어요")
    } finally {
      setIsMaking(false)
    }
  }

  return (
    <div className="flex flex-col gap-1 pb-24">
      <div className="mt-2 grid h-10 grid-cols-[2.5rem_1fr_2.5rem] items-center md:mt-0">
        <button
          type="button"
          aria-label="뒤로"
          onClick={() => router.back()}
          className="-ml-2 flex size-10 items-center justify-center text-muted-foreground"
        >
          <ChevronLeft className="size-6" />
        </button>
        <PageTitle title="엑셀 내보내기" barClassName="bg-foreground/60" />
        <span />
      </div>

      <p className="mt-6 px-1 text-[13px] text-muted-foreground">무엇을</p>
      <div className="overflow-hidden rounded-xl border">
        {EXPORT_KINDS.map((k) => {
          const on = kinds.has(k.value)
          return (
            <button
              key={k.value}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() =>
                setKinds((prev) => {
                  const next = new Set(prev)
                  if (next.has(k.value)) next.delete(k.value)
                  else next.add(k.value)
                  return next
                })
              }
              className="flex h-12 w-full items-center gap-3 border-b px-4 text-left last:border-b-0 active:bg-muted"
            >
              <span
                aria-hidden
                className={cn(
                  "flex size-[22px] items-center justify-center rounded-md border-[1.5px] text-xs",
                  on ? "border-[#0a84ff] bg-[#0a84ff] text-white" : "border-muted-foreground/60"
                )}
              >
                {on ? "✓" : null}
              </span>
              <span className={cn("w-11 rounded-[5px] py-0.5 text-center text-[11px] font-bold", TRASH_KIND_TAG[k.value])}>
                {k.label}
              </span>
              <span className={cn("ml-auto text-sm tabular-nums text-muted-foreground", isCounting && "opacity-50")}>
                {counts[k.value].toLocaleString("ko-KR")}
                {k.unit}
                {DATED_KINDS.includes(k.value) ? "" : " (전체)"}
              </span>
            </button>
          )
        })}
      </div>

      <p className="mt-5 px-1 text-[13px] text-muted-foreground">기간 (매출·지출·배차)</p>
      <div className="flex flex-wrap gap-2">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={periodKey === p.key}
            onClick={() => changePeriod(p.key)}
            className={cn(
              "h-9 rounded-full px-3.5 text-sm",
              periodKey === p.key ? "bg-foreground font-semibold text-background" : "bg-muted text-muted-foreground"
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      {periodKey === "custom" ? (
        <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          <input
            type="date"
            value={custom.from}
            max={custom.to}
            onChange={(e) => {
              const next = { ...custom, from: e.target.value }
              setCustom(next)
              changePeriod("custom", next)
            }}
            className="h-11 min-w-0 rounded-lg border bg-transparent px-3 text-base"
          />
          <span className="text-muted-foreground">~</span>
          <input
            type="date"
            value={custom.to}
            min={custom.from}
            onChange={(e) => {
              const next = { ...custom, to: e.target.value }
              setCustom(next)
              changePeriod("custom", next)
            }}
            className="h-11 min-w-0 rounded-lg border bg-transparent px-3 text-base"
          />
        </div>
      ) : null}

      <div className="mt-5 flex items-center gap-3 rounded-xl bg-muted/60 px-4 py-3">
        <FileSpreadsheet className="size-7 shrink-0 text-[#30a46c]" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{fileName}</span>
          <span className="block text-xs text-muted-foreground">
            {chosen.length > 0 ? `시트 ${chosen.length}개 · ${chosen.map((k) => k.label).join(" / ")}` : "종류를 골라 주세요"}
          </span>
        </span>
      </div>

      {readyFile ? (
        <div className="mt-4 flex flex-col gap-2 rounded-xl border px-4 py-3">
          <p className="text-sm">
            <span className="font-semibold">파일이 준비됐어요</span>
            <span className="block truncate text-xs text-muted-foreground">{readyFile.name}</span>
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void saveAs(readyFile)}
              className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#30a46c] text-[15px] font-semibold text-white active:opacity-80"
            >
              <Download className="size-4" />
              {isTouchDevice() ? "저장하기" : "다른 이름으로 저장"}
            </button>
            {canShareFile(readyFile) ? (
              <button
                type="button"
                onClick={() => void share(readyFile)}
                className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-muted text-[15px] font-semibold active:opacity-80"
              >
                <Share className="size-4" />
                공유하기
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <button
        type="button"
        disabled={chosen.length === 0 || isMaking}
        onClick={() => {
          setReadyFile(null)
          void make()
        }}
        className="mt-4 flex h-12 items-center justify-center rounded-xl bg-[#0a84ff] text-base font-semibold text-white disabled:opacity-40"
      >
        {isMaking ? "만드는 중…" : "엑셀 파일 만들기"}
      </button>
    </div>
  )
}
