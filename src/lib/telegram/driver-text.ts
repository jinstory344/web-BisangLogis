import type { DropoffType } from "@/lib/supabase/database.types"
import { parseAmountToken, parseDateLine, parseLoadLine, parseWeightLine } from "@/lib/telegram/parse-sale"

/**
 * 섭외된 기사가 보내 준 문자를 그대로 붙여넣은 것 읽기. 줄 순서는 기사마다 달라도 된다.
 *
 *   김진승
 *   서울86바7754
 *   010-9876-5432
 *   평택-이천          (없어도 됨: 상차지-하차지, →·~·> 도 됨)
 *   운임26만원         (없어도 됨: 기사가 받는 운임)
 *
 * 한 줄에 "김진승 서울86바7754 010-…"처럼 섞여 있어도 된다. 차량번호가 없으면 null(기사 문자가 아님).
 */
export type DriverText = {
  driverName: string | null
  plateNo: string
  phone: string | null
  origin: string | null
  destination: string | null
  /** 기사 운임(기사가 받는 돈). 거래처 청구 운임은 여기에 수수료를 더한 것. */
  driverAmount: number | null
  date: string | null
  dropoff: DropoffType | null
  cargoNote: string | null
  weightTon: number | null
  /** 어디에도 안 맞은 줄 — 비고로 */
  rest: string[]
}

/**
 * 차량번호: "서울86바7754", "86바7754", "서울 86바 7754".
 * 가운데 글자는 번호판에 쓰는 글자만("12월 1234", "300동 1204호"는 아님), 앞뒤에 숫자가 붙으면 아님.
 */
const PLATE_LETTER = "가나다라마거너더러머버서어저고노도로모보소오조구누두루무부수우주아바사자배하허호"
const PLATE = new RegExp(`(?<!\\d)(?:[가-힣]{2} ?)?\\d{2,3} ?[${PLATE_LETTER}] ?\\d{4}(?!\\d)`)
const PHONE = /01\d[-\s.]?\d{3,4}[-\s.]?\d{4}/
/** 경로 나누기: →·~·> 또는 한글(괄호) 사이의 '-' ("부산 e-마트"는 안 나눔) */
export const ROUTE_SPLIT = /\s*(?:->|→|➡|~|>)\s*|(?<=[가-힣)])\s*[-–—]\s*(?=[가-힣])/
const NAME = /^[가-힣]{2,4}$/
const NAME_SUFFIX = /\s*(?:기사님|기사|님)$/
/** "16P", "16 파렛" — 파렛 수만 쓴 물량 */
const PALLET = /^(\d{1,2})\s*(?:p|plt|파렛|파레트|빠|빠렛|빠레트)$/i

export function hasPlate(text: string): boolean {
  return PLATE.test(text)
}

function formatPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "")
  return digits.length === 11
    ? `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`
    : `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`
}

/** "운임 26만원", "26만", "260,000원", "기사운임26만" → 원 */
function parseDriverAmount(line: string): number | null {
  const text = line.replace(/\s/g, "").replace(/^(?:기사)?(?:운임|운송료|금액)[:：]?/, "")
  return parseAmountToken(text)
}

/** "평택-이천", "상차 평택 → 하차 이천" → [상차지, 하차지] */
function parseRouteLine(line: string): [string, string] | null {
  const parts = line
    .replace(/(?:상차지?|하차지?)[:：]?\s*/g, "")
    .split(ROUTE_SPLIT)
    .map((p) => p.trim())
    .filter(Boolean)
  return parts.length === 2 ? [parts[0], parts[1]] : null
}

export function parseDriverText(lines: string[], today: string): DriverText | null {
  const plateMatch = lines.map((line) => line.match(PLATE)).find(Boolean)
  if (!plateMatch) return null

  const result: DriverText = {
    driverName: null,
    plateNo: plateMatch[0].replace(/\s/g, ""),
    phone: null,
    origin: null,
    destination: null,
    driverAmount: null,
    date: null,
    dropoff: null,
    cargoNote: null,
    weightTon: null,
    rest: [],
  }
  const places: string[] = []

  for (const raw of lines) {
    let line = raw.trim()
    // 차량번호·전화가 있던 줄이면 그 옆 이름은 기사 이름("경기84바8658 김진용 010…창원~광주 26만")
    let idLine = false
    const phone = line.match(PHONE)
    if (phone && result.phone === null) {
      result.phone = formatPhone(phone[0])
      line = line.replace(phone[0], " ")
      idLine = true
    }
    if (line.match(PLATE)?.[0] === plateMatch[0]) {
      line = line.replace(plateMatch[0], " ")
      idLine = true
    }
    line = line.replace(/^(?:이름|성함|차량번호|차번호?|연락처|전화번호?|핸드폰)[:：]?\s*/, "").trim()
    if (!line) continue

    const compact = line.replace(/\s/g, "")
    if (compact === "당착") {
      result.dropoff = "SAME_DAY"
      continue
    }
    if (compact === "익착") {
      result.dropoff = "NEXT_DAY"
      continue
    }
    if (result.date === null) {
      const date = parseDateLine(line, today)
      if (date) {
        result.date = date
        continue
      }
    }
    if (result.driverAmount === null) {
      const amount = parseDriverAmount(line)
      // 100원 미만 숫자는 무게일 수 있다
      if (amount !== null && amount >= 1000) {
        result.driverAmount = amount
        continue
      }
    }
    if (result.cargoNote === null) {
      const load = parseLoadLine(line)
      if (load) {
        result.cargoNote = load.note
        if (load.weight !== null) result.weightTon = load.weight
        continue
      }
    }
    if (result.cargoNote === null) {
      const pallet = line.match(PALLET)
      if (pallet) {
        result.cargoNote = `${pallet[1]}p`
        continue
      }
    }
    // 한 줄에 여러 값("지병수 16P", "인천 이천 26만"): 운임·파렛·물량 토막을 떼어 내고 남은 글로 계속
    const tokens = line.split(/\s+/)
    if (tokens.length >= 2) {
      const kept: string[] = []
      for (const token of tokens) {
        if (idLine && result.driverName === null && NAME.test(token.replace(NAME_SUFFIX, ""))) {
          result.driverName = token.replace(NAME_SUFFIX, "")
          continue
        }
        if (result.driverAmount === null && /\d(?:만|원)$/.test(token)) {
          const amount = parseDriverAmount(token)
          if (amount !== null && amount >= 1000) {
            result.driverAmount = amount
            continue
          }
        }
        if (result.cargoNote === null) {
          const pallet = token.match(PALLET)
          const load = pallet ? null : parseLoadLine(token)
          if (pallet || load) {
            result.cargoNote = pallet ? `${pallet[1]}p` : (load?.note ?? null)
            continue
          }
        }
        kept.push(token)
      }
      line = kept.join(" ")
      if (!line) continue
    }
    if (result.weightTon === null) {
      const weight = parseWeightLine(line)
      if (weight !== null) {
        result.weightTon = weight
        continue
      }
    }
    if (result.origin === null) {
      const route = parseRouteLine(line)
      if (route) {
        ;[result.origin, result.destination] = route
        continue
      }
    }
    const name = line.replace(NAME_SUFFIX, "").trim()
    if (result.driverName === null && NAME.test(name)) {
      result.driverName = name
      continue
    }
    places.push(line)
  }

  // 경로를 "평택" / "이천" 두 줄로 쓴 경우
  if (result.origin === null && places.length >= 2) {
    result.origin = places.shift() ?? null
    result.destination = places.shift() ?? null
  }
  // 경로를 한 줄에 띄어 쓴 경우("인천   이천") — 남은 줄이 하나뿐이고 두 토막이면 상차지·하차지
  if (result.origin === null && places.length === 1 && places[0].split(/\s+/).length === 2) {
    ;[result.origin, result.destination] = places.shift()?.split(/\s+/) as [string, string]
  }
  result.rest = places
  return result
}
