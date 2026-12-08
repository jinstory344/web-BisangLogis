"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

import { setTaxInvoiceIssuedAction, updateTaxInvoiceStartDateAction } from "./actions"

/** "2026-12-01" → "2026년 12월 1일" */
function longDate(date: string): string {
  if (!date) return ""
  return `${date.slice(0, 4)}년 ${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`
}

/**
 * 발행할 것 탭 위쪽: 시작일 표시·바꾸기 + [모두 발행함](이미 손택스로 낸 건 정리용, 확인 창).
 */
export function PendingToolbar({
  startDate,
  saleIds,
  count,
}: {
  startDate: string
  saleIds: string[]
  count: number
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [confirmAll, setConfirmAll] = useState(false)
  const [editingDate, setEditingDate] = useState(false)
  const [draftDate, setDraftDate] = useState(startDate)

  function markAll() {
    startTransition(async () => {
      try {
        const changed = await setTaxInvoiceIssuedAction(saleIds, true)
        toast.success(`${count}장을 발행함으로 표시했어요 (매출 ${changed}건)`)
        router.refresh()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "저장하지 못했어요")
      } finally {
        setConfirmAll(false)
      }
    })
  }

  function saveStartDate() {
    startTransition(async () => {
      try {
        await updateTaxInvoiceStartDateAction(draftDate)
        toast.success(`${longDate(draftDate)} 매출부터 챙길게요`)
        router.refresh()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "저장하지 못했어요")
      } finally {
        setEditingDate(false)
      }
    })
  }

  return (
    <div className="flex items-center justify-between gap-2">
      <p className="text-xs text-muted-foreground">
        {longDate(startDate)} 매출부터{" "}
        <button
          type="button"
          className="underline underline-offset-2"
          onClick={() => {
            setDraftDate(startDate)
            setEditingDate(true)
          }}
        >
          바꾸기
        </button>
      </p>
      {count > 0 ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirmAll(true)}>
          모두 발행함
        </Button>
      ) : null}

      <AlertDialog open={confirmAll} onOpenChange={setConfirmAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{count}장을 모두 발행함으로 할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              이미 손택스로 발행한 계산서를 정리할 때 써요. 잘못 눌렀으면 발행함 탭에서 하나씩 되돌릴 수 있어요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction destructive={false} onClick={markAll} disabled={isPending}>
              모두 발행함
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={editingDate} onOpenChange={setEditingDate}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>며칠 매출부터 챙길까요?</AlertDialogTitle>
            <AlertDialogDescription>
              이 날짜 전 매출은 계산서 목록과 알림에 안 나와요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            type="date"
            value={draftDate}
            onChange={(e) => setDraftDate(e.target.value)}
            aria-label="시작일"
            className="h-11 text-base"
          />
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              destructive={false}
              onClick={saveStartDate}
              disabled={isPending || !draftDate || draftDate === startDate}
            >
              저장
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
