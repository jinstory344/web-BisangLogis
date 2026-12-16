"use client"

import { Copy, Download, Mail } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"

type LedgerFile = { url: string; name: string }
type MailText = { to: string; cc: string; subject: string; body: string }

async function copyText(label: string, text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`${label} 복사했어요`)
  } catch {
    toast.error("복사하지 못했어요")
  }
}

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
export function LedgerShare({ files, mail }: { files: LedgerFile[]; mail: MailText }) {
  const [busy, setBusy] = useState<"share" | "download" | null>(null)

  async function share() {
    setBusy("share")
    try {
      const made = await fetchFiles(files)
      if (navigator.canShare?.({ files: made })) {
        try {
          await navigator.share({ files: made, title: mail.subject, text: mail.body })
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

  const copies = [
    { label: "받는 사람", text: mail.to },
    { label: "참조", text: mail.cc },
    { label: "제목", text: mail.subject },
    { label: "본문", text: mail.body },
  ]

  return (
    <div className="flex flex-col gap-3">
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
      <div className="overflow-hidden rounded-xl border bg-card">
        <p className="border-b px-3 py-2 text-xs text-muted-foreground">
          [메일로 보내기]에 제목·본문을 같이 넘겨요. 메일 앱에 안 채워지면 아래를 눌러 복사해서 붙여넣으세요
        </p>
        <div className="px-3 py-2 text-sm">
          <p className="font-medium break-keep">{mail.subject}</p>
          <p className="mt-1 text-xs whitespace-pre-line text-muted-foreground">{mail.body}</p>
        </div>
        <div className="grid grid-cols-4 gap-1.5 border-t p-2">
          {copies.map((c) => (
            <Button
              key={c.label}
              type="button"
              variant="outline"
              size="sm"
              className="h-9 px-1 text-[13px]"
              onClick={() => copyText(c.label, c.text)}
            >
              <Copy className="size-3.5" />
              {c.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  )
}
