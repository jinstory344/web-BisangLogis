"use client"

import { useState, useTransition } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

import { setLedgerPlaceNameAction } from "./actions"

/** 원장 장소 이름. 누르면 원장에 적을 이름을 바꾸는 창 (같은 글로 적힌 배차 모두, 다음 달에도 적용) */
export function PlaceName({ raw, display }: { raw: string; display: string }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState(display)
  const [pending, startTransition] = useTransition()

  function save(next: string) {
    startTransition(async () => {
      try {
        await setLedgerPlaceNameAction(raw, next)
        toast.success("원장 표기를 바꿨어요")
        setOpen(false)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "저장하지 못했어요")
      }
    })
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setValue(display)
          setOpen(true)
        }}
        className="underline decoration-muted-foreground/40 decoration-dotted underline-offset-4"
      >
        {display}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>원장에 적을 이름</DialogTitle>
            <DialogDescription>배차에 적은 글: {raw}</DialogDescription>
          </DialogHeader>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            maxLength={200}
            autoFocus
            enterKeyHint="done"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) save(value)
            }}
          />
          <DialogFooter className="flex-row gap-2 sm:justify-between">
            {display !== raw ? (
              <Button type="button" variant="ghost" disabled={pending} onClick={() => save("")}>
                배차 글 그대로
              </Button>
            ) : (
              <span />
            )}
            <Button type="button" disabled={pending || !value.trim()} onClick={() => save(value)}>
              저장
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
