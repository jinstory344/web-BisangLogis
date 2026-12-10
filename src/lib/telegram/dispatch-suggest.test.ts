import { describe, expect, it } from "vitest"

import { matchRoutesByWords, routeWords, type HistoryRow } from "./dispatch-suggest"

describe("기사 문자 낱말로 지난 경로 찾기", () => {
  const row = (origin: string, destination: string, date = "2026-12-01") =>
    ({
      client_id: "c1",
      origin,
      destination,
      dispatch_date: date,
      freight_amount: 300_000,
      fee_amount: 0,
    }) as unknown as HistoryRow
  const history = [
    row("평택", "이천센터"),
    row("평택", "이천센터"),
    row("평택", "용인"),
    row("안성", "이천센터"),
    row("화성", "광주"),
  ]

  it("낱말 뽑기: 흔한 말·숫자 빼고", () => {
    expect(routeWords(["평택 냉동", "이천 물류센터", "26만"])).toEqual(["평택", "이천"])
  })

  it("상차·하차 둘 다 맞는 경로가 먼저", () => {
    const found = matchRoutesByWords(history, "c1", routeWords(["평택", "이천"]))
    expect(found.map((r) => `${r.origin}-${r.destination}`)).toEqual(["평택-이천센터", "평택-용인", "안성-이천센터"])
  })

  it("맞는 낱말이 없으면 빈 목록", () => {
    expect(matchRoutesByWords(history, "c1", routeWords(["부산", "김해"]))).toEqual([])
  })
})
