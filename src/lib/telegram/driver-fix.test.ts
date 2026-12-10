import { describe, expect, it } from "vitest"

import { changeLines, driverChanges, phoneLabel } from "./driver-fix"
import type { DriverText } from "./driver-text"

const text = (over: Partial<DriverText>): DriverText => ({
  driverName: null,
  plateNo: "서울86바7754",
  phone: null,
  origin: null,
  destination: null,
  driverAmount: null,
  date: null,
  dropoff: null,
  cargoNote: null,
  weightTon: null,
  rest: [],
  ...over,
})

const before = {
  driverName: "김진승",
  phone: "010-1111-2222",
  driverAmount: 260_000,
  origin: "평택",
  destination: "이천",
}

describe("고친 기사 문자", () => {
  it("똑같으면 바뀐 게 없다 (띄어쓰기·하이픈 무시)", () => {
    const same = text({
      driverName: "김진승",
      phone: "01011112222",
      driverAmount: 260_000,
      origin: "평택",
      destination: "이천",
    })
    expect(driverChanges(before, same)).toEqual([])
  })

  it("전화만 고침", () => {
    const changes = driverChanges(before, text({ driverName: "김진승", phone: "010-3333-4444" }))
    expect(changes.map((c) => c.field)).toEqual(["phone"])
    expect(changeLines(changes)).toEqual(["전화: 010-1111-2222 → 010-3333-4444"])
  })

  it("새 문자에 없는 값은 그대로로 본다", () => {
    expect(driverChanges(before, text({}))).toEqual([])
  })

  it("이름·운임·경로", () => {
    const changes = driverChanges(
      before,
      text({ driverName: "김진성", driverAmount: 280_000, origin: "평택", destination: "용인" })
    )
    expect(changeLines(changes)).toEqual([
      "이름: 김진승 → 김진성",
      "기사 운임: 260,000원 → 280,000원",
      "경로: 평택-이천 → 평택-용인",
    ])
  })

  it("전화 표기", () => {
    expect(phoneLabel("01012345678")).toBe("010-1234-5678")
    expect(phoneLabel("010-1234-5678")).toBe("010-1234-5678")
  })
})
