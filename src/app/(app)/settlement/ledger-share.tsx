"use client"

import { Download, Mail } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"

type LedgerFile = { url: string; name: string }

async function fetchFiles(files: LedgerFile[]): Promise<File[]> {
  return Promise.all(
    files.map(async (f) => {
      const res = await fetch(f.url)
      if (!res.ok) throw new Error((await res.text()) || "원장을 만들지 못했어요")
      const blob = await res.blob()
      return new File([blob], f.name, { type: blob.type })
    })
  )
}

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

/**
 * 원장 엑셀 받기:
 * [메일로 보내기] — 폰: 공유창에 엑셀 두 장을 함께 넘긴다(메일 앱을 고르면 첨부된 새 메일). 공유가 안 되는 곳은 내려받기.
 * [엑셀 받기] — 두 장을 내려받기 폴더로.
 */
export function LedgerShare({ files, month }: { files: LedgerFile[]; month: string }) {
  const [busy, setBusy] = useState<"share" | "download" | null>(null)
  const [, m] = month.split("-").map(Number)

  async function share() {
    setBusy("share")
    try {
      const made = await fetchFiles(files)
      if (navigator.canShare?.({ files: made })) {
        try {
          await navigator.share({ files: made, title: `${m}월 거래처 원장` })
        } catch (err) {
          if (err instanceof DOMException && (err.name === "AbortError" || err.name === "NotAllowedError")) return
          throw err
        }
      } else {
        made.forEach(download)
        toast.success("이 기기는 공유창이 없어 내려받았어요. 메일에 첨부해 주세요")
      }
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "원장을 만들지 못했어요")
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    setBusy("download")
    try {
      const made = await fetchFiles(files)
      made.forEach(download)
      toast.success(`${made.length}장 내려받았어요`)
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "원장을 만들지 못했어요")
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" className="h-11" disabled={busy !== null} onClick={share}>
        <Mail className="size-4" />
        {busy === "share" ? "만드는 중…" : `메일로 보내기 (${files.length}장)`}
      </Button>
      <Button type="button" variant="outline" className="h-11" disabled={busy !== null} onClick={save}>
        <Download className="size-4" />
        {busy === "download" ? "만드는 중…" : "엑셀 받기"}
      </Button>
    </div>
  )
}
