import { describe, expect, it } from "vitest"

import { parseDispatchLines } from "@/lib/telegram/parse-dispatch"
import { parseExpenseLines } from "@/lib/telegram/parse-expense"
import { parseSaleLines } from "@/lib/telegram/parse-sale"
import { normalizeSpoken, splitSpoken } from "@/lib/telegram/spoken"

const today = "2026-11-14"
const clients = [
  { id: "c-ato", name: "아토무역" },
  { id: "c-jo", name: "조은푸드 육대장" },
]
const sources = [
  { major: "거래처", sub: null },
  { major: "카카오톡", sub: null },
  { major: "카카오톡", sub: "스마일" },
  { major: "지인", sub: null },
]
const vehicles = [{ id: "v-1", plate_no: "서울86바7754", driver_name: "김진승", driver_phone: "010-1111-2222" }]
const categories = [
  { major: "차량", minor: "주유비" },
  { major: "차량", minor: "주차" },
  { major: "생활", minor: "식비" },
  { major: "생활", minor: "주차" },
]

describe("normalizeSpoken", () => {
  it("받아쓰기가 띄워 놓은 금액·날짜·전화·차량번호를 붙인다", () => {
    expect(normalizeSpoken("33만 원")).toBe("330000원")
    expect(normalizeSpoken("2만 5천 원")).toBe("25000원")
    expect(normalizeSpoken("5천 원 150,000 원")).toBe("5000원 150,000원")
    expect(normalizeSpoken("11월 23일")).toBe("11/23")
    expect(normalizeSpoken("010 1234 5678")).toBe("010-1234-5678")
    expect(normalizeSpoken("서울 86바 7754")).toBe("서울86바7754")
    expect(normalizeSpoken("냉동 3 파레트 1.5 톤")).toBe("냉동3 1.5톤")
    expect(normalizeSpoken("할부 6개월 50 리터")).toBe("6개월 50L")
    expect(normalizeSpoken("수수료 2만 원")).toBe("수20000원")
    // 천안·이천 같은 지명은 금액이 아니다
    expect(normalizeSpoken("11월 23일 천안 이천")).toBe("11/23 천안 이천")
  })

  it("에서/까지로 상차지·하차지를 맨 앞에 둔다", () => {
    expect(splitSpoken("15만 원 현금 평택에서 이천까지")).toEqual(["평택", "이천", "150000원", "현금"])
    expect(splitSpoken("평택 이천 15만")).toEqual(["평택", "이천", "150000원"])
  })
})

describe("말로 한 줄에 넣은 메시지", () => {
  it("매출", () => {
    const r = parseSaleLines(["어제 평택에서 이천까지 15만 원 현금 카톡 스마일 김재천"], { today, sources, clients })
    expect(r.ok && r.value).toMatchObject({
      sale_date: "2026-11-13",
      origin: "평택",
      destination: "이천",
      supply_amount: 150000,
      payment_method: "CASH",
      source_major: "카카오톡",
      source_sub: "스마일",
      source_minor: "김재천",
    })
  })

  it("매출 — 거래처와 담당자", () => {
    const r = parseSaleLines(["평택에서 이천까지 아토무역 이준호 20만"], { today, sources, clients })
    expect(r.ok && r.value).toMatchObject({
      origin: "평택",
      destination: "이천",
      client_id: "c-ato",
      contact_name: "이준호",
      supply_amount: 200000,
    })
  })

  it("지출", () => {
    const r = parseExpenseLines(["주유 8만 원 카드 50리터"], { today, categories })
    expect(r.ok && r.value).toMatchObject({
      category_minor: "주유비",
      amount: 80000,
      payment_method: "CARD",
      liters: 50,
    })
    const card = parseExpenseLines(["차량 주차 5천 원 삼성 복지"], { today, categories, cards: ["삼성복지"] })
    expect(card.ok && card.value).toMatchObject({
      category_major: "차량",
      category_minor: "주차",
      amount: 5000,
      card_name: "삼성복지",
    })
    // 카드 줄임말: 삼복=삼성복지, 신복=신한복지, 기업=우리기업
    const cards = ["삼성복지", "신한복지", "우리기업"]
    const short = parseExpenseLines(["차량 주차 5천 원 삼복"], { today, categories, cards })
    expect(short.ok && short.value).toMatchObject({ amount: 5000, card_name: "삼성복지" })
    const lines = parseExpenseLines(["주유비", "8만 기업"], { today, categories, cards })
    expect(lines.ok && lines.value).toMatchObject({ amount: 80_000, card_name: "우리기업" })
    const own = parseExpenseLines(["주유비", "8만", "신복"], { today, categories, cards })
    expect(own.ok && own.value).toMatchObject({ card_name: "신한복지" })
  })

  it("배차", () => {
    const r = parseDispatchLines(
      ["아토무역 이재근 010 1234 5678 평택에서 이천까지 33만 원 수수료 2만 원 냉동 3 1.5톤 익착 김진승"],
      { today, clients, vehicles }
    )
    expect(r.ok && r.value).toMatchObject({
      client_id: "c-ato",
      contact_name: "이재근",
      contact_phone: "010-1234-5678",
      origin: "평택",
      destination: "이천",
      freight_amount: 330000,
      fee_amount: 20000,
      cargo_note: "냉동3p",
      weight_ton: 1.5,
      dropoff_type: "NEXT_DAY",
      vehicle_id: "v-1",
    })
    const two = parseDispatchLines(["조은푸드 육대장 부산에서 대구까지 30만 서울 86바 7754 김진승"], {
      today,
      clients,
      vehicles,
    })
    expect(two.ok && two.value).toMatchObject({
      client_id: "c-jo",
      origin: "부산",
      destination: "대구",
      vehicle_id: "v-1",
    })
  })

  it("줄을 나눠 쓴 원래 방식은 그대로", () => {
    const r = parseSaleLines(["75만", "피셔", "부산대"], { today, sources, clients })
    expect(r.ok && r.value).toMatchObject({ origin: "피셔", destination: "부산대", supply_amount: 750000 })
  })
})
