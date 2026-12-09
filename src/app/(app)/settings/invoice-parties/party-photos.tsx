"use client"

import { useRouter } from "next/navigation"
import { useTransition } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import type { PartyPhoto } from "@/lib/invoice-party-photos"

import { removeInvoicePartyPhotoAction } from "./actions"

/**
 * 청구처에 붙여 둔 사업자등록증 사진(텔레그램 봇으로 보낸 것).
 * 누르면 원본이 새 창에서 열려 크게 볼 수 있다. [떼기]로 사진을 지운다.
 */
export function PartyPhotos({ partyId, photos }: { partyId: string; photos: PartyPhoto[] }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  if (photos.length === 0) return null

  function remove(path: string) {
    if (!window.confirm("이 사진을 뗄까요? 되돌릴 수 없어요.")) return
    startTransition(async () => {
      const result = await removeInvoicePartyPhotoAction(partyId, path)
      if (result.error) {
        toast.error(result.error)
        return
      }
      toast.success("사진을 뗐어요")
      router.refresh()
    })
  }

  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="px-1 text-[13px] text-muted-foreground">
        📷 붙여 둔 사진 {photos.length}장 · 누르면 크게 보여요
      </h3>
      <ul className="flex flex-col gap-2">
        {photos.map((photo) => (
          <li key={photo.path} className="overflow-hidden rounded-xl border bg-card">
            <a href={photo.url} target="_blank" rel="noreferrer">
              {/* 서명 주소(1시간)라 next/image 최적화를 쓰지 않는다 */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt="사업자 정보 사진" className="block max-h-[70vh] w-full object-contain" />
            </a>
            <div className="flex justify-end border-t px-2 py-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive"
                disabled={isPending}
                onClick={() => remove(photo.path)}
              >
                떼기
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
