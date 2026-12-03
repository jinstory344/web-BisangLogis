import { Great_Vibes, Racing_Sans_One } from "next/font/google"

/** HOME 제목 문구 "Beyond your dream!" 글꼴 (기울어진 스포티한 글씨) */
export const sloganFont = Racing_Sans_One({
  subsets: ["latin"],
  weight: "400",
  display: "swap",
})

/** 12월 HOME 제목 "Merry Christmas!" 글꼴 (카드에 쓰는 필기체) */
export const christmasFont = Great_Vibes({
  subsets: ["latin"],
  weight: "400",
  display: "swap",
})
