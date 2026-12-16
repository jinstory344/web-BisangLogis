"use client"

import { Check, ChevronDown, Phone } from "lucide-react"
import { useOptimistic, useState, useTransition } from "react"
import { toast } from "sonner"

import type { DriverPayout } from "@/lib/client-ledger"
import { formatMonthDay, toSeoulDate } from "@/lib/date"
import { formatKRW } from "@/lib/money"
import { cn } from "@/lib/utils"

import { setDriverPaidAction } from "./actions"

/** 기사 입금 체크리스트: 동그라미를 누르면 입금함 ↔ 미입금. 줄을 누르면 배차 내역이 펼쳐진다. */
export function DriverChecklist({ drivers }: { drivers: DriverPayout[] }) {
  const [paidMap, setPaid] = useOptimistic(
    Object.fromEntries(drivers.map((d) => [d.key, d.paid])) as Record<string, boolean>,
    (state, change: { key: string; paid: boolean }) => ({ ...state, [change.key]: change.paid })
  )
  const [, startTransition] = useTransition()
  const [open, setOpen] = useState<string | null>(null)

  function toggle(driver: DriverPayout) {
    const next = !paidMap[driver.key]
    startTransition(async () => {
      setPaid({ key: driver.key, paid: next })
      try {
        await setDriverPaidAction(driver.dispatchIds, next)
        toast.success(next ? `${driver.name} ${formatKRW(driver.payout)} 입금함` : `${driver.name} 입금 표시를 풀었어요`)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "저장하지 못했어요")
      }
    })
  }

  return (
    <ul className="overflow-hidden rounded-xl border bg-card">
      {drivers.map((driver) => {
        const paid = paidMap[driver.key]
        const expanded = open === driver.key
        return (
          <li key={driver.key} className="border-b last:border-b-0">
            <div className="flex items-center gap-1 pr-3">
              <button
                type="button"
                role="checkbox"
                aria-checked={paid}
                aria-label={`${driver.name} 입금함`}
                onClick={() => toggle(driver)}
                className="flex size-14 shrink-0 items-center justify-center"
              >
                <span
                  className={cn(
                    "flex size-7 items-center justify-center rounded-full border-2 transition-colors",
                    paid ? "border-emerald-500 bg-emerald-500 text-white" : "border-muted-foreground/40"
                  )}
                >
                  {paid ? <Check className="size-4" strokeWidth={3} /> : null}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setOpen(expanded ? null : driver.key)}
                aria-expanded={expanded}
                className="flex min-w-0 flex-1 items-center gap-2 py-2.5 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className={cn("block text-[15px] font-medium", paid && "text-muted-foreground line-through")}>
                    {driver.name}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[driver.plate, `${driver.count}건`, paid && driver.paidAt ? `${formatMonthDay(toSeoulDate(driver.paidAt))} 입금` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span
                  className={cn(
                    "shrink-0 text-[15px] font-semibold tabular-nums",
                    paid && "font-normal text-muted-foreground"
                  )}
                >
                  {formatKRW(driver.payout)}
                </span>
                <ChevronDown
                  className={cn("size-4 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")}
                />
              </button>
            </div>
            {expanded ? (
              <div className="border-t bg-muted/30 px-4 py-2 text-sm">
                {driver.phone ? (
                  <a href={`tel:${driver.phone}`} className="mb-1.5 inline-flex items-center gap-1.5 text-primary">
                    <Phone className="size-3.5" />
                    {driver.phone}
                  </a>
                ) : null}
                <ul className="flex flex-col gap-1">
                  {driver.items.map((item) => (
                    <li key={item.id} className="flex items-start gap-2">
                      <span className="w-11 shrink-0 tabular-nums text-muted-foreground">{formatMonthDay(item.date)}</span>
                      <span className="min-w-0 flex-1 break-keep">{item.route}</span>
                      <span className="shrink-0 text-right tabular-nums">
                        {formatKRW(item.freight - item.fee)}
                        <span className="block text-[11px] text-muted-foreground">
                          {formatKRW(item.freight)} − {formatKRW(item.fee)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
