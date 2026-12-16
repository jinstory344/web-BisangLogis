/**
 * 거래처 원장 메일 문안. 매달 바뀌는 건 "N년 M월"뿐이라 달만 넣어 만든다.
 * 받는 사람·참조는 육대장·이화수 모두 같다 (바뀌면 이 파일만 고친다).
 */
export const LEDGER_MAIL_TO = "metmet31@yukdaejang.com"
export const LEDGER_MAIL_CC = "ss99pjh@yukdaejang.com"

export function ledgerMail(month: string): { to: string; cc: string; subject: string; body: string } {
  const [y, m] = month.split("-").map(Number)
  const label = `${y}년 ${m}월`
  return {
    to: LEDGER_MAIL_TO,
    cc: LEDGER_MAIL_CC,
    subject: `[흑룡운수] ${label} 마감원장 발송 건`,
    body: [
      "안녕하세요.",
      "흑룡운수 김진승 부장입니다.",
      "",
      `${label} 마감원장 첨부하여 보내드립니다.`,
      "확인하시고 상이한 부분 있으시면 회신 부탁드립니다.",
      "",
      "감사합니다.",
    ].join("\n"),
  }
}
