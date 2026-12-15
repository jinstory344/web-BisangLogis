import { describe, expect, it } from "vitest"

import {
  clientOrigins,
  contactPlan,
  parseContactText,
  rankContacts,
  clientRoutes,
  feeFor,
  guessClientByRoute,
  hospitalMode,
  joinHospitals,
  originDestinations,
  parseTypedAmount,
  rankClients,
  routeDriverAmounts,
  splitHospitals,
  type HistoryRow,
} from "@/lib/telegram/dispatch-suggest"
import { hasPlate, parseDriverText } from "@/lib/telegram/driver-text"
import { parseDispatchLines } from "@/lib/telegram/parse-dispatch"

const today = "2026-12-08"

describe("기사 문자 읽기", () => {
  it("세 줄(이름·차량번호·연락처)", () => {
    const d = parseDriverText(["김진승", "서울86바7754", "01098765432"], today)
    expect(d).toMatchObject({
      driverName: "김진승",
      plateNo: "서울86바7754",
      phone: "010-9876-5432",
      origin: null,
      driverAmount: null,
    })
  })

  it("순서가 섞여도, 경로·운임까지", () => {
    const d = parseDriverText(["010-9876-5432", "평택-이천", "김진승 기사", "86바 7754", "운임26만원"], today)
    expect(d).toMatchObject({
      driverName: "김진승",
      plateNo: "86바7754",
      phone: "010-9876-5432",
      origin: "평택",
      destination: "이천",
      driverAmount: 260000,
    })
  })

  it("한 줄에 섞여 있어도", () => {
    const d = parseDriverText(["김진승 서울86바7754 010-9876-5432", "부산3곳 → 에스엔씨메이드", "20만"], today)
    expect(d).toMatchObject({
      driverName: "김진승",
      plateNo: "서울86바7754",
      origin: "부산3곳",
      destination: "에스엔씨메이드",
      driverAmount: 200000,
    })
  })

  it("차량번호·이름·전화·경로·운임이 한 줄 (전화 뒤에 바로 경로)", () => {
    const d = parseDriverText(["경기84바8658 김진용 01024205566창원~전광주 26만"], today)
    expect(d).toMatchObject({
      driverName: "김진용",
      plateNo: "경기84바8658",
      phone: "010-2420-5566",
      origin: "창원",
      destination: "전광주",
      driverAmount: 260000,
    })
  })

  it("이름 먼저, 띄어 쓴 전화, '16빠'는 파렛", () => {
    const d = parseDriverText(["김진철 경기80사1025 010 3686 8137 16빠"], today)
    expect(d).toMatchObject({ driverName: "김진철", plateNo: "경기80사1025", phone: "010-3686-8137", cargoNote: "16p" })
    expect(d?.origin).toBeNull()
  })

  it("병원 여러 곳 경로", () => {
    const d = parseDriverText(["홍길동", "경기12가3456", "피셔-칠곡경북대,부산대병원"], today)
    expect(d?.origin).toBe("피셔")
    expect(d?.destination).toBe("칠곡경북대,부산대병원")
  })

  it("차량번호가 없으면 기사 문자가 아님", () => {
    expect(hasPlate("안녕하세요")).toBe(false)
    expect(hasPlate("12월 1234")).toBe(false)
    expect(hasPlate("300동 1204호")).toBe(false)
    expect(hasPlate("총 25톤 1500")).toBe(false)
    expect(hasPlate("경기 86 바 7754")).toBe(true)
    expect(parseDriverText(["김진승", "010-9876-5432"], today)).toBeNull()
  })
})

const history: HistoryRow[] = [
  {
    client_id: "jo",
    dispatch_date: "2026-12-08",
    origin: "인천남동 조은푸드",
    destination: "동탄CJ 2센터",
    freight_amount: 300000,
    fee_amount: 40000,
  },
  {
    client_id: "ato",
    dispatch_date: "2026-12-07",
    origin: "부산3곳",
    destination: "에스엔씨메이드",
    freight_amount: 200000,
    fee_amount: 0,
  },
  {
    client_id: "wy",
    dispatch_date: "2026-12-07",
    origin: "피셔",
    destination: "영남대병원",
    freight_amount: 200000,
    fee_amount: 0,
  },
  {
    client_id: "jo",
    dispatch_date: "2026-12-06",
    origin: "인천남동 조은푸드",
    destination: "평택컬리",
    freight_amount: 210000,
    fee_amount: 30000,
  },
  {
    client_id: "wy",
    dispatch_date: "2026-12-04",
    origin: "피셔",
    destination: "칠곡경북대,영남대병원",
    freight_amount: 300000,
    fee_amount: 0,
  },
  {
    client_id: "ato",
    dispatch_date: "2026-12-03",
    origin: "부산3곳",
    destination: "에스엔씨메이드",
    freight_amount: 220000,
    fee_amount: 0,
  },
  {
    client_id: "wy",
    dispatch_date: "2026-12-03",
    origin: "피셔",
    destination: "칠곡경북대,영남대,부산대병원",
    freight_amount: 550000,
    fee_amount: 0,
  },
  {
    client_id: "ato",
    dispatch_date: "2026-12-01",
    origin: "부산서구",
    destination: "인천쿠팡17센터",
    freight_amount: 420000,
    fee_amount: 0,
  },
  {
    client_id: "wy",
    dispatch_date: "2026-11-19",
    origin: "피셔",
    destination: "전북대,화순전남대병원(+리턴)",
    freight_amount: 450000,
    fee_amount: 0,
  },
]

describe("버튼 후보", () => {
  it("거래처는 많이 배차한 순", () => {
    expect(rankClients(history)).toEqual(["wy", "ato", "jo"])
  })

  it("거래처 경로는 자주 간 것 먼저, 운임은 가장 최근", () => {
    const routes = clientRoutes(history, "ato")
    expect(routes[0]).toMatchObject({ origin: "부산3곳", destination: "에스엔씨메이드", freight: 200000, count: 2 })
    expect(routes[1].destination).toBe("인천쿠팡17센터")
  })

  it("상차지 → 그 상차지의 하차지", () => {
    expect(clientOrigins(history, "ato")).toEqual(["부산3곳", "부산서구"])
    const dests = originDestinations(history, "ato", "부산 3곳")
    expect(dests).toHaveLength(1)
    expect(dests[0]).toMatchObject({ destination: "에스엔씨메이드", freight: 200000, count: 2 })
    expect(originDestinations(history, "ato", "부산서구")[0].destination).toBe("인천쿠팡17센터")
  })

  it("운임 후보: 같은 경로의 지난 기사 운임(청구 − 수수료)", () => {
    expect(routeDriverAmounts(history, "jo", "인천남동 조은푸드", "동탄CJ 2센터")).toEqual([260000])
    expect(routeDriverAmounts(history, "ato", "부산3곳", "에스엔씨메이드")).toEqual([200000, 220000])
  })

  it("운임 숫자만 입력", () => {
    expect(parseTypedAmount("26")).toBe(260000)
    expect(parseTypedAmount("26.5")).toBe(265000)
    expect(parseTypedAmount("26만")).toBe(260000)
    expect(parseTypedAmount("260000")).toBe(260000)
    expect(parseTypedAmount("260,000원")).toBe(260000)
    expect(parseTypedAmount("운임 26")).toBe(260000)
    expect(parseTypedAmount("평택")).toBeNull()
    expect(parseTypedAmount("0")).toBeNull()
  })

  it("경로로 거래처 찾기 (띄어쓰기 무시)", () => {
    expect(guessClientByRoute(history, "부산3곳", "에스엔씨 메이드")).toBe("ato")
    expect(guessClientByRoute(history, "평택", "이천")).toBeNull()
  })

  it("수수료: 같은 경로의 지난 수수료, 없는 거래처는 0", () => {
    expect(feeFor(history, "jo", "인천남동 조은푸드", "동탄CJ 2센터")).toBe(40000)
    expect(feeFor(history, "jo", "인천남동 조은푸드", "김포컬리")).toBe(40000) // 처음 가는 경로 → 최근 수수료
    expect(feeFor(history, "ato", "부산3곳", "에스엔씨메이드")).toBe(0)
  })
})

describe("담당자", () => {
  const row = (client_id: string, contact_name: string | null) => ({
    client_id,
    dispatch_date: "2026-12-01",
    origin: "가",
    destination: "나",
    freight_amount: 100000,
    fee_amount: 0,
    contact_name,
    contact_phone: contact_name ? "010-1111-2222" : null,
  })

  it("대부분 담당자 없이 등록한 거래처는 없음 (조은물류)", () => {
    const rows = [...Array(10)].map(() => row("jm", null)).concat([row("jm", "이광일")])
    expect(contactPlan(rows, "jm")).toEqual({ mode: "none" })
  })

  it("담당자가 섞여 있으면 고르기 (아토무역)", () => {
    expect(contactPlan([row("ato", "이재근"), row("ato", "이준호"), row("ato", "이재근")], "ato")).toEqual({
      mode: "pick",
    })
  })

  it("담당자 버튼: 최근에 자주 쓴 순, 등록만 된 담당자는 뒤에", () => {
    const rows = [row("ato", "새담당"), row("ato", "이재근"), row("ato", "이준호"), row("ato", "이재근")]
    const registered = [
      { name: "이준호", phone: "010-0000-0001" },
      { name: "홍진규", phone: "010-0000-0003" },
    ]
    expect(rankContacts(rows, "ato", registered)).toEqual([
      { name: "이재근", phone: "010-1111-2222" },
      { name: "새담당", phone: "010-1111-2222" },
      { name: "이준호", phone: "010-0000-0001" },
      { name: "홍진규", phone: "010-0000-0003" },
    ])
  })

  it("담당자 이름 입력", () => {
    expect(parseContactText("홍길동")).toEqual({ name: "홍길동", phone: null })
    expect(parseContactText("홍길동 01012345678")).toEqual({ name: "홍길동", phone: "010-1234-5678" })
    expect(parseContactText("담당 김과장")).toEqual({ name: "김과장", phone: null })
    expect(parseContactText("12345")).toBeNull()
  })

  it("한 명이면 그 사람", () => {
    expect(contactPlan([row("k", "이사님"), row("k", "이사님")], "k")).toEqual({
      mode: "auto",
      name: "이사님",
      phone: "010-1111-2222",
    })
  })
})

describe("병원 골라 담기", () => {
  it("병원 이름 나누기", () => {
    expect(splitHospitals("칠곡경북대,영남대,부산대병원")).toEqual(["칠곡경북대", "영남대", "부산대"])
    expect(splitHospitals("전북대,화순전남대병원(+리턴)")).toEqual(["전북대", "화순전남대"])
  })

  it("우영처럼 하차지가 병원이면 병원 모드, 상차지는 피셔", () => {
    const mode = hospitalMode(history, "wy")
    expect(mode?.origin).toBe("피셔")
    expect(mode?.hospitals.slice(0, 2)).toEqual(["영남대", "칠곡경북대"])
    expect(hospitalMode(history, "ato")).toBeNull()
  })

  it("끝에만 병원", () => {
    expect(joinHospitals(["칠곡경북대", "부산대"])).toBe("칠곡경북대,부산대병원")
  })
})

describe("ㅂㅊ 입력 보강", () => {
  it("한글 사이 '-'만 경로로 나눔", () => {
    const r = parseDispatchLines(["부산 e-마트", "33만", "아토무역"], {
      today,
      clients: [{ id: "c-ato", name: "아토무역" }],
      vehicles: [],
    })
    expect(r.ok).toBe(false)
  })

  it("차량 줄 번호는 따로 쓴 번호가 덮지 않음", () => {
    const r = parseDispatchLines(["평택", "이천", "아토무역", "서울86바7754 김진승 010-9876-5432", "010-5555-6666"], {
      today,
      clients: [{ id: "c-ato", name: "아토무역" }],
      vehicles: [],
    })
    expect(r.ok && r.value.driver_phone_snapshot).toBe("010-9876-5432")
  })

  const ctx = {
    today,
    clients: [{ id: "c-ato", name: "아토무역" }],
    vehicles: [] as { id: string; plate_no: string; driver_name: string; driver_phone: string | null }[],
  }

  it("한 줄 경로와 전화번호만 있는 줄", () => {
    const r = parseDispatchLines(["평택-이천", "33만", "아토무역", "서울86바7754 김진승", "010-9876-5432"], ctx)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.origin).toBe("평택")
    expect(r.value.destination).toBe("이천")
    expect(r.value.driver_phone_snapshot).toBe("010-9876-5432")
  })
})

describe("운임·수수료 쉼표 입력", () => {
  it("'30,3' = 청구 운임 30만·수수료 3만", async () => {
    const { parseFreightAndFee } = await import("@/lib/telegram/dispatch-suggest")
    expect(parseFreightAndFee("30,3")).toEqual({ freight: 300000, fee: 30000 })
    expect(parseFreightAndFee("30, 3")).toEqual({ freight: 300000, fee: 30000 })
    expect(parseFreightAndFee("30만,3만")).toEqual({ freight: 300000, fee: 30000 })
    expect(parseFreightAndFee("30,0")).toEqual({ freight: 300000, fee: 0 })
    expect(parseFreightAndFee("260,000")).toBeNull()
    expect(parseFreightAndFee("30")).toBeNull()
    expect(parseFreightAndFee("3,30")).toBeNull()
  })
})

describe("기사 문자: 한 줄에 여러 값", () => {
  it("'지병수 16P' / '인천 이천 26만'", async () => {
    const { parseDriverText } = await import("@/lib/telegram/driver-text")
    const parsed = parseDriverText(["인천83사9688", "지병수    16P", "01051214888", "인천   이천  26만"], "2026-12-09")
    expect(parsed).toMatchObject({
      plateNo: "인천83사9688",
      driverName: "지병수",
      phone: "010-5121-4888",
      origin: "인천",
      destination: "이천",
      driverAmount: 260000,
      cargoNote: "16p",
    })
    expect(parsed?.rest).toEqual([])
  })
})

describe("상차 시간·물량 단계", () => {
  it("거래처가 늘 안 적으면 건너뛰고, 많이 쓴 시간을 먼저", async () => {
    const { skipLoadStep, topHours, hourLabel } = await import("@/lib/telegram/dispatch-suggest")
    const base = { dispatch_date: "2026-12-10", origin: "a", destination: "b", freight_amount: 1, fee_amount: 0 }
    const after = "2026-12-10T00:00:00Z"
    const rows = [
      { ...base, client_id: "A", created_at: after, load_hour: null },
      { ...base, client_id: "A", created_at: after, load_hour: null },
      { ...base, client_id: "B", created_at: after, load_hour: 9 },
      { ...base, client_id: "B", created_at: after, load_hour: null },
      { ...base, client_id: "C", created_at: after, load_hour: null },
      { ...base, client_id: "D", created_at: "2026-01-01T00:00:00Z", load_hour: null },
      { ...base, client_id: "D", created_at: "2026-01-02T00:00:00Z", load_hour: null },
    ]
    const hasHour = (r: { load_hour?: number | null }) => r.load_hour != null
    expect(skipLoadStep(rows, "A", hasHour)).toBe(true)
    expect(skipLoadStep(rows, "B", hasHour)).toBe(false)
    expect(skipLoadStep(rows, "C", hasHour)).toBe(false)
    expect(skipLoadStep(rows, "D", hasHour)).toBe(false)
    expect(topHours(rows, "A")).toEqual([7, 18])
    expect(topHours(rows, "B")).toEqual([7, 9])
    expect(hourLabel(9)).toBe("09시")
  })

  it("분 단위: 적어 보낸 시간 읽기, 많이 쓴 시각, 표시", async () => {
    const { parseTimeText, topTimes, timeLabel } = await import("@/lib/telegram/dispatch-suggest")
    for (const s of ["9:30", "09:30", "0930", "930", "9시30분", "9시 30분", "9시 반", "9.30"]) {
      expect(parseTimeText(s)).toBe(570)
    }
    expect(parseTimeText("9시")).toBe(540)
    expect(parseTimeText("18")).toBe(1080)
    expect(parseTimeText("24:00")).toBeNull()
    expect(parseTimeText("9:75")).toBeNull()
    expect(parseTimeText("내일")).toBeNull()
    const base = { dispatch_date: "2026-12-10", origin: "a", destination: "b", freight_amount: 1, fee_amount: 0 }
    const rows = [
      { ...base, client_id: "A", load_hour: 9, load_minute: 30 },
      { ...base, client_id: "A", load_hour: 9, load_minute: 30 },
      { ...base, client_id: "A", load_hour: 7, load_minute: null },
    ]
    expect(topTimes(rows, "A")).toEqual([420, 570])
    expect(topTimes(rows, "Z")).toEqual([])
    expect(timeLabel(9, 30)).toBe("09시 30분")
    expect(timeLabel(9, 5)).toBe("09시 05분")
    expect(timeLabel(9, null)).toBe("09시")
  })

  it("거래처 글: 날짜 아래 상차 시간, 그 아래 경로·물량", async () => {
    const { buildDispatchInfo } = await import("@/lib/memos")
    const text = buildDispatchInfo({
      dispatch_date: "2026-12-10",
      load_hour: 9,
      load_minute: null,
      origin: "인천",
      destination: "이천",
      cargo_note: "냉동3p",
      weight_ton: null,
      cargo_box_type: null,
      pallet_count: null,
      plate_no_snapshot: "인천83사9688",
      driver_name_snapshot: "지병수",
      driver_phone_snapshot: "010-5121-4888",
      freight_amount: 300000,
    } as never)
    expect(text.split("\n").slice(0, 4)).toEqual(["[12/10(목)]", "09시", "인천 - 이천", "냉동3p"])
  })
})

describe("버튼 이름 겹침", () => {
  it("버튼 배차 버튼은 배차메모 버튼(dm:메모id)과 겹치지 않는다", async () => {
    const fs = await import("node:fs")
    const src = fs.readFileSync("src/lib/telegram/dispatch-draft.ts", "utf8")
    expect(src).not.toMatch(/callback_data: `dm:/)
  })
})
