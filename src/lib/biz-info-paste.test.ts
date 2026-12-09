import { describe, expect, it } from "vitest"

import { hasAnyBizInfo, parseBizInfoText } from "./biz-info-paste"

// 체크섬이 맞는 사업자번호 (국세청 공개 예시 모양)
const BIZ = "123-45-67891"

describe("parseBizInfoText — 라벨 있는 글", () => {
  it("기본 라벨과 콜론", () => {
    const r = parseBizInfoText(
      [
        "상호: (주)우영로지스",
        `사업자등록번호: ${BIZ}`,
        "대표자: 홍길동",
        "주소: 경기도 평택시 포승읍 평택항로 100",
        "업태: 운수업",
        "종목: 화물운송",
        "이메일: woo@example.com",
      ].join("\n")
    )
    expect(r).toEqual({
      name: "(주)우영로지스",
      biz_no: BIZ,
      ceo_name: "홍길동",
      address: "경기도 평택시 포승읍 평택항로 100",
      biz_type: "운수업",
      biz_item: "화물운송",
      contact_email: "woo@example.com",
    })
  })

  it("글자 사이 공백 라벨(상 호, 업 태), 콜론 없음, 전각 콜론", () => {
    const r = parseBizInfoText(
      ["상 호 더엠컴퍼니", "대표자명 김철수", "사업장소재지：서울특별시 중구 세종대로 1", "업 태 도소매", "종 목 잡화"].join("\n")
    )
    expect(r.name).toBe("더엠컴퍼니")
    expect(r.ceo_name).toBe("김철수")
    expect(r.address).toBe("서울특별시 중구 세종대로 1")
    expect(r.biz_type).toBe("도소매")
    expect(r.biz_item).toBe("잡화")
  })

  it("한 줄에 업태·종목 같이", () => {
    const r = parseBizInfoText("업 태 : 운수업    종 목 : 화물운송")
    expect(r.biz_type).toBe("운수업")
    expect(r.biz_item).toBe("화물운송")
  })

  it("업태/종목 한데 적은 모양", () => {
    const r = parseBizInfoText("업태/종목 : 운수업 / 화물자동차운송")
    expect(r.biz_type).toBe("운수업")
    expect(r.biz_item).toBe("화물자동차운송")
  })

  it("라벨 다음 줄에 값 (사진 글자 복사로 줄이 끊김)", () => {
    const r = parseBizInfoText(["상호", "롤랩", "사업장 소재지", ": 경기도 이천시 마장면", "덕이로 123 (2층)", "대표", "이영희"].join("\n"))
    expect(r.name).toBe("롤랩")
    expect(r.address).toBe("경기도 이천시 마장면 덕이로 123 (2층)")
    expect(r.ceo_name).toBe("이영희")
  })

  it("사업자등록증 사진 글자", () => {
    const r = parseBizInfoText(
      [
        "사 업 자 등 록 증",
        "(일반과세자)",
        `등록번호 : ${BIZ}`,
        "상 호 : 주주부린물류",
        "성 명 : 박민수   생 년 월 일 : 1980 년 01 월 01 일",
        "개 업 연 월 일 : 2015 년 03 월 02 일",
        "사업장 소재지 : 경기도 화성시 향남읍",
        "발해로 55",
        "사업의 종류 : 업태 운수업 종목 화물운송",
        "발 급 사 유 : 신규",
        "전자세금계산서 전용 메일주소 : jubu@naver.com",
      ].join("\n")
    )
    expect(r).toEqual({
      name: "주주부린물류",
      biz_no: BIZ,
      ceo_name: "박민수",
      address: "경기도 화성시 향남읍 발해로 55",
      biz_type: "운수업",
      biz_item: "화물운송",
      contact_email: "jubu@naver.com",
    })
  })

  it("법인 사업자등록증 (법인명(단체명), 대표자, 본점소재지)", () => {
    const r = parseBizInfoText(
      ["법인명(단체명) : 주식회사 한빛", "대 표 자 : 최대표", "본점소재지 : 인천광역시 서구 1", `사업자등록번호 ${BIZ.replace(/-/g, "")}`].join("\n")
    )
    expect(r.name).toBe("주식회사 한빛")
    expect(r.ceo_name).toBe("최대표")
    expect(r.address).toBe("인천광역시 서구 1")
    expect(r.biz_no).toBe(BIZ)
  })

  it("상호(법인명) : 처럼 괄호 설명 붙은 라벨", () => {
    expect(parseBizInfoText("상호(법인명) : 다온물류").name).toBe("다온물류")
  })

  it("값 안의 낱말을 라벨로 착각하지 않음 (대표물류, 대표전화)", () => {
    const r = parseBizInfoText(["상호 : 대표물류", "대표전화 : 031-123-4567", "대표자 : 김대표"].join("\n"))
    expect(r.name).toBe("대표물류")
    expect(r.ceo_name).toBe("김대표")
    expect(r.biz_no).toBe("")
  })

  it("전화·팩스 줄은 다른 칸에 섞이지 않음", () => {
    const r = parseBizInfoText(["주소 : 서울시 강남구 1", "전화 : 02-123-4567", "팩스 : 02-123-4568"].join("\n"))
    expect(r.address).toBe("서울시 강남구 1")
    expect(r.biz_no).toBe("")
  })

  it("(인) 꼬리 지우기, 이름 끝 '인'은 그대로", () => {
    expect(parseBizInfoText("대표자 : 홍길동 (인)").ceo_name).toBe("홍길동")
    expect(parseBizInfoText("상호 : 우리인").name).toBe("우리인")
  })

  it("E-mail 라벨, @ 앞뒤 공백 섞임", () => {
    expect(parseBizInfoText("E-mail : abc @ daum.net").contact_email).toBe("abc@daum.net")
  })

  it("윈도 줄바꿈·NBSP·전각 공백", () => {
    const r = parseBizInfoText("상호 :　가나물류\r\n대표 : 김가나\r\n")
    expect(r.name).toBe("가나물류")
    expect(r.ceo_name).toBe("김가나")
  })
})

describe("parseBizInfoText — 라벨 없는 글", () => {
  it("사업자번호·이메일만이라도", () => {
    const r = parseBizInfoText(`안녕하세요 계산서 부탁드립니다\n${BIZ}\nhello@corp.co.kr`)
    expect(r.biz_no).toBe(BIZ)
    expect(r.contact_email).toBe("hello@corp.co.kr")
    expect(r.name).toBe("")
  })

  it("하이픈 없는 10자리, 공백 섞인 번호", () => {
    expect(parseBizInfoText("1234567891").biz_no).toBe(BIZ)
    expect(parseBizInfoText("번호 123 45 67891 입니다").biz_no).toBe(BIZ)
  })

  it("전화번호는 사업자번호로 보지 않음", () => {
    expect(parseBizInfoText("010-1234-5678\n0311234567").biz_no).toBe("")
  })

  it("여러 번호면 체크섬 맞는 것", () => {
    expect(parseBizInfoText("111-11-11111 / 123-45-67891").biz_no).toBe(BIZ)
  })

  it("거래처 [복사] 모양: 머리줄 → 상호, 시·도로 시작하는 줄 → 주소", () => {
    const r = parseBizInfoText(
      ["< 조은물류 사업자정보 >", "", BIZ, "조은물류", "홍길동", "경기도 평택시 청북읍 1", "운수업, 화물운송", "a@b.kr"].join("\n")
    )
    expect(r.name).toBe("조은물류")
    expect(r.biz_no).toBe(BIZ)
    expect(r.address).toBe("경기도 평택시 청북읍 1")
    expect(r.contact_email).toBe("a@b.kr")
  })

  it("시·도 이름으로 시작하는 상호(인천냉동)는 주소로 잡지 않는다", () => {
    const r = parseBizInfoText(["인천냉동", BIZ, "인천 남동구 남동대로 100", "a@b.kr"].join("\n"))
    expect(r.address).toBe("인천 남동구 남동대로 100")
  })

  it("띄어 쓴 이메일도 붙여서 찾는다", () => {
    const r = parseBizInfoText("메일 : joeun @ hanmail . net")
    expect(r.contact_email).toBe("joeun@hanmail.net")
  })

  it("빈 글", () => {
    const r = parseBizInfoText("  \n ")
    expect(hasAnyBizInfo(r)).toBe(false)
  })
})

describe("봇: 사업자 정보 글인지", () => {
  it("상호+대표·주소 또는 맞는 사업자번호면 사업자 정보", async () => {
    const { looksLikeBizInfo } = await import("@/lib/biz-info-paste")
    expect(looksLikeBizInfo("상호: 주주부린물류\n대표자: 홍길동\n주소: 경기 평택시 어딘가 1")?.name).toBe("주주부린물류")
    expect(looksLikeBizInfo("평택\n이천")).toBeNull()
    expect(looksLikeBizInfo("홍길동\n010-1234-5678")).toBeNull()
  })
})
