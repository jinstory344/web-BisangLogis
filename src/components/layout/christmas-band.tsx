import type { CSSProperties, ReactNode } from "react"

/** 12월 한 달만 HOME 머리를 크리스마스 모양으로 (서울 날짜 YYYY-MM-DD) */
export function isChristmasSeason(today: string): boolean {
  return today.slice(5, 7) === "12"
}

// 눈송이 자리·크기·속도는 고정값으로 흩어 둔다(서버·폰 화면이 똑같이 그려지게)
const FLAKES = Array.from({ length: 26 }, (_, i) => ({
  left: (i * 37 + 5) % 100,
  size: 2 + ((i * 7) % 4),
  duration: 6 + ((i * 5) % 7),
  delay: -((i * 13) % 11),
  drift: (i % 2 ? 1 : -1) * (8 + ((i * 3) % 12)),
}))

/** 크리스마스 빨강 띠 + 천천히 내리는 눈. 안의 내용(검색·제목·달력)은 눈 위에 그려진다. */
export function ChristmasBand({ children }: { children: ReactNode }) {
  return (
    <div className="relative -mx-4 overflow-hidden bg-linear-to-b from-[#7a1419] to-[#a8232b] px-4 pt-7 pb-5">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        {FLAKES.map((flake, i) => (
          <span
            key={i}
            className="snowflake absolute -top-2 rounded-full bg-white/85"
            style={
              {
                left: `${flake.left}%`,
                width: flake.size,
                height: flake.size,
                animationDuration: `${flake.duration}s`,
                animationDelay: `${flake.delay}s`,
                "--drift": `${flake.drift}px`,
              } as CSSProperties
            }
          />
        ))}
      </div>
      <div className="relative">{children}</div>
    </div>
  )
}
