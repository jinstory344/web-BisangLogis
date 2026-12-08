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

// 반짝이는 별 자리 (가로 %, 위에서 px, 크기 px, 늦게 시작 s)
const STARS = [
  [6, 8, 11, 0],
  [27, 4, 9, 0.8],
  [44, 14, 8, 1.6],
  [63, 5, 10, 0.4],
  [84, 12, 9, 1.2],
  [95, 30, 8, 2],
  [3, 40, 8, 1.4],
] as const

/**
 * 어두운 바탕 + 천천히 내리는 눈 + 반짝이는 별 + 눈 언덕 위 트리·눈사람 + 가끔 지나가는 루돌프 썰매.
 * 안의 내용(검색·제목·달력)은 그 위에 그려진다.
 */
export function ChristmasBand({ children, className = "bg-background" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`relative -mx-4 overflow-hidden px-4 pt-9 pb-12 ${className}`}>
      <div aria-hidden className="pointer-events-none absolute inset-0">
        {STARS.map(([left, top, size, delay], i) => (
          <span
            key={i}
            className="twinkle absolute leading-none text-[#fac775]"
            style={{ left: `${left}%`, top, fontSize: size, animationDelay: `${delay}s` }}
          >
            ✦
          </span>
        ))}
        {/* 오른쪽에서 왼쪽으로 가끔 지나가는 루돌프 썰매 */}
        <span className="sleigh absolute top-1 left-full text-[15px] leading-none whitespace-nowrap">🦌🦌🛷🎅</span>
      </div>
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
      {/* 맨 아래 하얀 눈 언덕 (물결) */}
      <svg
        aria-hidden
        viewBox="0 0 400 36"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-9 w-full"
      >
        <path
          d="M0 18 C40 2 85 2 125 14 C165 28 195 30 235 16 C275 2 325 2 362 14 C382 20 394 20 400 17 L400 36 L0 36 Z"
          fill="#eef1f4"
        />
        <path d="M0 27 C60 18 110 33 170 27 C230 21 290 35 400 25 L400 36 L0 36 Z" fill="#dfe5eb" />
      </svg>
      {/* 눈 언덕 위 트리(왼쪽 언덕)와 눈사람(오른쪽 언덕) */}
      <span aria-hidden className="pointer-events-none absolute bottom-[22px] left-[17%] text-[22px] leading-none">🎄</span>
      <span aria-hidden className="pointer-events-none absolute bottom-[24px] left-[77%] text-[26px] leading-none">⛄</span>
      <div className="relative">{children}</div>
    </div>
  )
}
