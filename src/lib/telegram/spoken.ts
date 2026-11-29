/**
 * 말로 한 줄에 쭉 넣은 메시지(폰 키보드 마이크 받아쓰기) → 봇이 읽는 "한 줄에 하나" 모양으로 나눈다.
 * 예: "평택에서 이천까지 33만 원 현금" → ["평택", "이천", "330000원", "현금"]
 * 상차지는 "~에서", 하차지는 "~까지"를 붙이면 확실하고, 안 붙이면 나온 순서대로 상차지 → 하차지.
 * 원래처럼 줄을 나눠 쓴 메시지에는 쓰지 않는다.
 */

export type SpokenKnown = {
  /** 띄어 말해도 한 덩어리로 붙일 이름(거래처·카드·분류·출처 하위분류) */
  names?: readonly string[]
  /** 이 이름 바로 뒤 사람 이름 한 단어는 같은 줄(거래처 + 담당자) */
  people?: readonly string[]
  /** 이 말 뒤 단어를 쉼표로 이어 한 줄로(출처 "카톡,스마일,김재천" / 분류 "차량,주유비") */
  heads?: readonly string[]
}

const REGIONS = "서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주"
// 차량번호 가운데 글자 (만·천·원·월·일처럼 금액·날짜에 쓰는 글자는 없다)
const PLATE_LETTERS = "가나다라마거너더러머버서어저고노도로모보소오조구누두루무부수우주아바사자배하허호"
const PALLET = "(?:\\s*(?:파레트|파렛트|파렛|팔레트|빠레트|p))?"
const START = "(?<=^|\\s)"
const END = "(?=\\s|$)"

const PLATE = new RegExp(`^(?:${REGIONS})?\\d{2,3}[${PLATE_LETTERS}]\\d{4}$`)
const PHONE = /^01\d-\d{3,4}-\d{4}$/

const KEYWORDS = new Set([
  "현금", "이체", "계좌이체", "카드", "토스", "토스페이", "카카오", "카카오페이", "카페이",
  "세금", "계산서", "세금계산서", "당착", "익착", "오늘", "어제", "그제", "그저께",
  "윙", "탑", "카고", "냉동탑", "냉장윙", "할부",
])

function won(value: number): string {
  return `${Math.round(value)}원`
}

const num = (text: string) => Number(text.replace(/,/g, ""))

/** 받아쓰기가 띄워 놓은 금액·날짜·전화번호·차량번호 등을 봇이 아는 한 덩어리로 붙인다 */
export function normalizeSpoken(text: string): string {
  return (
    text
      // 문장 부호(받아쓰기가 넣는 마침표·쉼표 뒤 띄어쓰기)
      .replace(/[.。!?]+(?=\s|$)/g, " ")
      .replace(/[,，](?=\s)/g, " ")
      .replace(/(01\d)[\s-]*(\d{3,4})[\s-]*(\d{4})(?!\d)/g, "$1-$2-$3")
      .replace(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g, "$1/$2")
      // "33만 원", "2만 5천 원", "5천 원", "80,000 원" → "330000원" (뒤에 '천안'처럼 글자가 붙으면 금액 아님)
      .replace(/(\d[\d,]*(?:\.\d+)?)\s*만(?:\s*(\d{1,4})\s*천)?(?:\s*원)?(?![가-힣])/g, (_, man: string, chun?: string) =>
        won(num(man) * 10_000 + (chun ? Number(chun) * 1_000 : 0))
      )
      .replace(/(\d[\d,]*(?:\.\d+)?)\s*천(?:\s*원)?(?![가-힣])/g, (_, chun: string) => won(num(chun) * 1_000))
      .replace(/(\d[\d,]*)\s+원(?![가-힣])/g, "$1원")
      .replace(/(\d+(?:\.\d)?)\s*(?:리터|L|l)(?![A-Za-z가-힣])/g, "$1L")
      .replace(/할부\s*(\d{1,2})\s*개월/g, "$1개월")
      .replace(/(\d{1,2})\s*개월(?:\s*할부)?/g, "$1개월")
      .replace(/(\d+(?:\.\d+)?)\s*톤/g, "$1톤")
      .replace(/수수료\s*(?=\d)/g, "수")
      .replace(new RegExp(`${START}(냉동|냉장|상온|실온|냉동탑|냉장윙|윙|탑|카고)\\s*(\\d{1,2})${PALLET}${END}`, "g"), "$1$2")
      .replace(
        new RegExp(`${START}(${REGIONS})?\\s*(\\d{2,3})\\s*([${PLATE_LETTERS}])\\s*(\\d{4})${END}`, "g"),
        (_, region: string | undefined, a: string, b: string, c: string) => `${region ?? ""}${a}${b}${c}`
      )
  )
}

const key = (text: string) => text.replace(/\s/g, "").toLowerCase()

export function splitSpoken(text: string, known: SpokenKnown = {}): string[] {
  const tokens = normalizeSpoken(text)
    .split(/\s+/)
    .map((token) => token.replace(/^[,，]+|[,，]+$/g, ""))
    .filter(Boolean)
  const names = new Set((known.names ?? []).map(key))
  const people = new Set((known.people ?? []).map(key))
  const heads = new Set((known.heads ?? []).map(key))
  const isWord = (t: string | undefined): t is string =>
    !!t && /^[가-힣A-Za-z]+$/.test(t) && !KEYWORDS.has(t) && !/(에서|부터|까지)$/.test(t)
  const isPersonName = (t: string | undefined): t is string => isWord(t) && /^[가-힣]{2,4}$/.test(t) && !names.has(key(t))

  let from: string | null = null
  let to: string | null = null
  const lines: string[] = []

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]

    const place = token.match(/^(.+?)(에서부터|에서|부터|까지)$/)
    if (place) {
      if (place[2] === "까지" && to === null) to = place[1]
      else if (place[2] !== "까지" && from === null) from = place[1]
      else lines.push(place[1])
      continue
    }

    let line = token
    // 띄어 말한 이름("조은푸드 육대장", "삼성 복지")은 한 덩어리로
    for (let n = 3; n >= 2; n--) {
      const part = tokens.slice(i, i + n)
      if (part.length === n && part.every(isWord) && names.has(key(part.join("")))) {
        line = part.join(" ")
        i += n - 1
        break
      }
    }

    const prev = lines.at(-1)
    const prevLast = prev?.split(" ").at(-1)
    if (PHONE.test(line) && prev !== undefined && !/01\d-/.test(prev) && (isWord(prevLast) || PLATE.test(prevLast ?? ""))) {
      // 전화번호는 바로 앞 이름(담당자·차주) 줄에 붙인다
      lines[lines.length - 1] = `${prev} ${line}`
      continue
    }
    if (heads.has(key(line)) && isWord(tokens[i + 1])) {
      // "카톡 스마일 김재천" → "카톡,스마일,김재천": 둘째 단어가 하위분류일 때만 한 단어 더
      const parts = [line, tokens[++i]]
      if (names.has(key(parts[1])) && isWord(tokens[i + 1])) parts.push(tokens[++i])
      line = parts.join(",")
    } else if ((people.has(key(line)) || PLATE.test(line)) && isPersonName(tokens[i + 1])) {
      // "아토무역 이재근"(담당자), "서울86바7754 김진승"(차주)
      line = `${line} ${tokens[++i]}`
    }
    lines.push(line)
  }

  if (from !== null) return [from, ...(to !== null ? [to] : []), ...lines]
  return to !== null ? [...lines, to] : lines
}

/** 줄을 나누지 않고 한 줄로 쓴(말한) 메시지인지 */
export function isSpokenLine(lines: readonly string[]): boolean {
  return lines.length === 1 && /\s/.test(lines[0].trim())
}
