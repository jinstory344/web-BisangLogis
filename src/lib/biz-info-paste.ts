/**
 * 문자로 받은 사업자 정보 글(또는 아이폰에서 사진 속 글자를 복사한 글)을 칸별로 나눈다.
 * 순수 함수 — 무료, AI 판독 없음. 틀릴 수 있으니 화면에서 칸별로 고칠 수 있게 보여 준다.
 *
 * - 라벨 인식: "상 호", "대표자명", "사업장소재지", "업 태 : 운수업  종 목 : 화물운송"처럼
 *   글자 사이 공백·":" 유무·한 줄에 여러 라벨을 처리한다.
 * - 라벨 없이 값만 있으면 사업자번호(000-00-00000 또는 10자리)·이메일만이라도 찾는다.
 * - 사업자등록증 사진 글자("등록번호", "성 명", "사업의 종류 : 업태 … 종목 …")도 처리한다.
 */
import { formatBizNo, isValidBizNoChecksum, normalizeBizNo } from "@/lib/biz-no"

export type BizInfoField = "name" | "biz_no" | "ceo_name" | "address" | "biz_type" | "biz_item" | "contact_email"

export type ParsedBizInfo = Record<BizInfoField, string>

/** 값으로 쓰는 라벨 (긴 것부터 맞춰 보도록 정렬해서 쓴다) */
const FIELD_LABELS: Record<BizInfoField, string[]> = {
  name: ["상호명", "상호", "법인명(단체명)", "법인명", "단체명", "회사명", "업체명", "거래처명"],
  biz_no: ["사업자등록번호", "사업자번호", "등록번호", "사업자no", "사업자"],
  ceo_name: ["대표자성명", "대표자명", "대표자", "대표이사", "대표명", "대표", "성명"],
  address: ["사업장소재지", "사업장주소", "본점소재지", "소재지", "주소", "사업장"],
  biz_type: ["업태"],
  biz_item: ["종목", "업종"],
  contact_email: [
    "전자세금계산서전용메일주소",
    "전자세금계산서메일",
    "계산서메일",
    "세금계산서메일",
    "이메일주소",
    "메일주소",
    "이메일",
    "메일",
    "e-mail",
    "email",
  ],
}

/** 값은 버리지만 앞 라벨의 값이 여기서 끝나야 하는 라벨 */
const STOP_LABELS = [
  "사업의종류",
  "생년월일",
  "개업연월일",
  "개업일",
  "법인등록번호",
  "주민등록번호",
  "발급사유",
  "과세유형",
  "공동사업자",
  "전화번호",
  "전화",
  "연락처",
  "휴대폰",
  "핸드폰",
  "팩스",
  "fax",
  "tel",
  "계좌번호",
  "계좌",
  "은행",
  "예금주",
  "담당자",
  "홈페이지",
]

/** 콜론 없이 줄 가운데에 나와도 라벨로 보는 것 (사업자등록증의 "업태 운수업 종목 화물운송") */
const BARE_MIDLINE_FIELDS: BizInfoField[] = ["biz_type", "biz_item"]

type LabelDef = { field: BizInfoField | null; pattern: string; length: number }

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** "상호" → "상[ \t]*호" (사진 글자 복사로 글자 사이에 공백이 끼어도 맞게) */
function spaced(label: string): string {
  return [...label].map(escapeRegex).join("[ \\t]*")
}

const LABEL_DEFS: LabelDef[] = [
  ...(Object.entries(FIELD_LABELS) as [BizInfoField, string[]][]).flatMap(([field, labels]) =>
    labels.map((label) => ({ field, pattern: spaced(label), length: label.length }))
  ),
  ...STOP_LABELS.map((label) => ({ field: null, pattern: spaced(label), length: label.length })),
].sort((a, b) => b.length - a.length)

const LABEL_REGEX = new RegExp(LABEL_DEFS.map((d) => `(${d.pattern})`).join("|"), "gi")

/** 공백 비슷한 글자·전각 콜론·줄바꿈 정리 */
function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ 　﻿​\t]/g, " ")
    .replace(/[：﹕]/g, ":")
    .replace(/[‐‑‒–—―－]/g, "-")
}

type Hit = { field: BizInfoField | null; start: number; end: number }

/** 한 줄에서 라벨 위치 찾기. 값 안의 낱말을 라벨로 착각하지 않도록 앞뒤를 본다. */
function findHits(line: string): Hit[] {
  const hits: Hit[] = []
  LABEL_REGEX.lastIndex = 0
  for (let m = LABEL_REGEX.exec(line); m; m = LABEL_REGEX.exec(line)) {
    const index = m.slice(1).findIndex((g) => g !== undefined)
    const def = LABEL_DEFS[index]
    const start = m.index
    const end = start + m[0].length
    const before = line.slice(0, start)
    const after = line.slice(end)
    const atLineStart = /^[\s\-*•·▶▷■□○●◆◇>【\[(]*\d*[.)]?\s*$/.test(before)
    const colonAfter = /^\s*:/.test(after)
    const spaceBefore = before === "" || /[\s,/|]$/.test(before)
    const spaceAfter = after === "" || /^\s/.test(after)
    // 라벨 바로 뒤에 괄호 설명이 붙는 경우: "상호(법인명) :"
    const parenThenColon = /^\s*\([^)]{0,10}\)\s*:/.test(after)

    let ok = false
    if (colonAfter || parenThenColon) ok = atLineStart || spaceBefore
    else if (atLineStart) ok = spaceAfter
    else if (def.field && BARE_MIDLINE_FIELDS.includes(def.field)) ok = spaceBefore && spaceAfter
    if (!ok) {
      // 겹친 짧은 라벨을 다시 찾을 수 있게 한 글자만 넘긴다
      LABEL_REGEX.lastIndex = start + 1
      continue
    }
    let realEnd = end
    const paren = after.match(/^\s*\([^)]{0,10}\)(?=\s*:)/)
    if (paren) realEnd += paren[0].length
    hits.push({ field: def.field, start, end: realEnd })
  }
  return hits
}

function cleanValue(value: string): string {
  return value
    .replace(/^[\s:=\-–>|]+/, "")
    .replace(/[\s,;/|]+$/, "")
    .replace(/\s{2,}/g, " ")
    .trim()
}

const EMAIL_REGEX = /[A-Za-z0-9._%+-]+\s*@\s*[A-Za-z0-9-]+(?:\s*\.\s*[A-Za-z0-9-]+)*\s*\.\s*[A-Za-z]{2,}/

function findEmail(text: string): string {
  const m = text.match(EMAIL_REGEX)
  return m ? m[0].replace(/\s+/g, "") : ""
}

/** 3-2-5 (구분자 - . 공백 허용) 또는 0으로 시작하지 않는 10자리 */
// 앞 글자 검사는 lookbehind 대신 (^|[^\d-]) — 옛 아이폰 사파리(16.4 전)에서도 돌게
const BIZ_NO_REGEX = /(?:^|[^\d-])(\d{3})\s*[-.\s]\s*(\d{2})\s*[-.\s]\s*(\d{5})(?![\d-])|(?:^|[^\d-])([1-9]\d{9})(?![\d-])/g

function bizNoCandidates(text: string): string[] {
  const found: string[] = []
  BIZ_NO_REGEX.lastIndex = 0
  for (let m = BIZ_NO_REGEX.exec(text); m; m = BIZ_NO_REGEX.exec(text)) {
    const digits = m[4] ?? `${m[1]}${m[2]}${m[3]}`
    if (digits[0] !== "0") found.push(digits)
  }
  return found
}

/** 여러 개면 체크섬이 맞는 것을 먼저 */
function pickBizNo(text: string): string {
  const candidates = bizNoCandidates(text)
  const best = candidates.find(isValidBizNoChecksum) ?? candidates[0]
  return best ? formatBizNo(best) : ""
}

const PHONE_LIKE = /(?:^|\D)0\d{1,2}[-.\s)]?\d{3,4}[-.\s]?\d{4}(?:\D|$)/

/** 주소가 다음 줄로 넘어간 것 같은지 (사진 글자 복사로 줄이 끊긴 경우) */
function looksLikeAddressTail(line: string): boolean {
  if (line.length > 60 || line.includes(":") || line.includes("@")) return false
  if (bizNoCandidates(line).length > 0 || PHONE_LIKE.test(line)) return false
  return /\d|층|호|동|로|길|번지|리|읍|면|구|시|군|\(|\)/.test(line)
}

// 시·도 이름 뒤에 공백이 와야 주소로 본다("인천냉동"·"서울물류" 같은 상호를 주소로 잡지 않게)
const PROVINCE =
  /^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|충청북|충청남|전북|전남|전라북|전라남|경북|경남|경상북|경상남|제주)(특별시|광역시|특별자치시|특별자치도|도|시)?\s/

/**
 * 사업자 정보 글 → 칸별 값. 못 찾은 칸은 "".
 * 사업자번호는 000-00-00000 모양으로 돌려준다.
 */
export function parseBizInfoText(text: string): ParsedBizInfo {
  const result: ParsedBizInfo = {
    name: "",
    biz_no: "",
    ceo_name: "",
    address: "",
    biz_type: "",
    biz_item: "",
    contact_email: "",
  }
  const lines = normalizeText(text)
    .split("\n")
    .map((l) => l.trim())

  const usedLines = new Set<number>()
  let anyLabel = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    // "업태/종목 : 운수업 / 화물운송" — 라벨 둘을 한데 적은 모양
    const both = line.match(/^업\s*태\s*[/,·및]\s*종\s*목\s*:?\s*(.+)$/)
    if (both) {
      const [type, ...item] = both[1].split(/\s*[/,·]\s*/)
      anyLabel = true
      usedLines.add(i)
      if (!result.biz_type) result.biz_type = cleanValue(type ?? "")
      if (!result.biz_item) result.biz_item = cleanValue(item.join(", "))
      continue
    }
    const hits = findHits(line)
    if (hits.length === 0) continue
    anyLabel = true
    usedLines.add(i)

    hits.forEach((hit, h) => {
      const next = hits[h + 1]
      let value = cleanValue(line.slice(hit.end, next ? next.start : line.length))
      let lastLine = i
      // 라벨만 있고 값은 다음 줄에: "상호\n우영로지스", "사업장 소재지\n: 경기도 …"
      if (!value && !next) {
        for (let j = i + 1; j < lines.length && j <= i + 2; j++) {
          if (!lines[j]) continue
          if (findHits(lines[j]).length > 0) break
          value = cleanValue(lines[j])
          lastLine = j
          usedLines.add(j)
          break
        }
      }
      if (hit.field === "biz_no") value = pickBizNo(value) // 번호 모양이 없으면 버린다("사 업 자 등 록 증" 제목 등)
      if (hit.field === "contact_email") value = findEmail(value)
      if (!hit.field || !value || result[hit.field]) return

      if (hit.field === "address" && !next) {
        // 끊긴 주소 이어 붙이기
        for (let j = lastLine + 1; j < lines.length; j++) {
          const tail = lines[j]
          if (!tail || findHits(tail).length > 0 || !looksLikeAddressTail(tail)) break
          value = `${value} ${cleanValue(tail)}`
          usedLines.add(j)
        }
      }
      result[hit.field] = value
    })
  }

  // 값 다듬기
  result.name = result.name.replace(/\s*\((?:인|서명)\)$/, "").replace(/\s*귀하$/, "").trim()
  result.ceo_name = result.ceo_name.replace(/\s*\((?:인|서명)\)$/, "").trim()

  // 라벨이 없어도 사업자번호·이메일은 글 전체에서 찾는다
  if (!result.biz_no) result.biz_no = pickBizNo(normalizeText(text))
  if (!result.contact_email) result.contact_email = findEmail(normalizeText(text))

  // 라벨 없는 줄에서 조금 더: "< 조은물류 사업자정보 >" 머리 → 상호, 시·도로 시작하는 줄 → 주소
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line || usedLines.has(i)) continue
    if (!result.name) {
      const head = line.match(/^[<〈《\[【(]?\s*(.+?)\s*사업자\s*(?:등록\s*)?정보\s*[>〉》\]】)]?$/)
      if (head && invoiceNameLooksOk(head[1])) {
        result.name = head[1].trim()
        continue
      }
    }
    if (!result.address && !anyLabel && PROVINCE.test(line) && !line.includes("@")) {
      let value = line
      for (let j = i + 1; j < lines.length && lines[j] && looksLikeAddressTail(lines[j]); j++) {
        value = `${value} ${lines[j]}`
        usedLines.add(j)
      }
      result.address = value.replace(/\s{2,}/g, " ")
    }
  }

  return result
}

function invoiceNameLooksOk(value: string): boolean {
  return value.length > 0 && value.length <= 50 && !/\d{3}/.test(value)
}

/** 붙여 넣은 글에서 하나라도 찾았는지 */
export function hasAnyBizInfo(info: ParsedBizInfo): boolean {
  return Object.values(info).some((v) => v !== "")
}

/** 사업자 정보 글로 볼지: 번호 규칙이 맞는 사업자번호가 있거나, 상호와 (대표자·주소·사업자번호 중 하나) */
export function looksLikeBizInfo(text: string): ParsedBizInfo | null {
  const info = parseBizInfoText(text)
  const validNo = info.biz_no !== "" && isValidBizNoChecksum(normalizeBizNo(info.biz_no))
  if (validNo || (info.name && (info.ceo_name || info.address || info.biz_no))) return info
  return null
}
