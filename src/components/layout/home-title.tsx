import { isChristmasSeason } from "@/components/layout/christmas-band"
import { getTodayInSeoul } from "@/lib/date"
import { christmasFont, sloganFont } from "@/lib/fonts"
import { cn } from "@/lib/utils"

/** HOME 제목 문구 "Beyond your dream!" (기울어진 스포티한 글꼴). 12월에는 필기체 "Merry Christmas!" */
export function HomeTitle() {
  if (isChristmasSeason(getTodayInSeoul())) {
    return (
      <span className={cn(christmasFont.className, "text-[34px] leading-8 font-normal whitespace-nowrap")}>
        <span className="text-[#e5484d]">Merry</span> <span className="text-[#5bb974]">Christmas!</span>
      </span>
    )
  }
  return (
    <span className={cn(sloganFont.className, "text-[24px] font-normal whitespace-nowrap")}>
      Beyond your dream!
    </span>
  )
}
