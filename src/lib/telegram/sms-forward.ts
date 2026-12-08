import "server-only"

import { createHash } from "node:crypto"

/**
 * 아이폰 단축어로 기사 문자를 자동으로 넘겨받는 열쇠.
 * 봇 열쇠(TELEGRAM_BOT_TOKEN)에서 만들어 환경변수를 하나 덜 쓴다. 봇 대화방에서 "단축어"라고 보내면 알려 준다.
 */
export function smsForwardToken(botToken: string): string {
  return createHash("sha256").update(`bisang-sms:${botToken}`).digest("hex").slice(0, 32)
}

export const SMS_FORWARD_URL = "https://www.bisang.co/api/telegram/sms"

/** 봇에서 "단축어"라고 보내면 오는 설정 안내(주소·열쇠). 허락된 대화방에서만 보인다. */
export function shortcutGuide(token: string): string {
  return [
    "📱 아이폰 단축어 설정",
    "",
    "단축어 앱 › 자동화 › 새로운 자동화 › 메시지",
    "· 메시지 내용 포함: 010",
    "· 즉시 실행 켜기",
    "",
    "동작: URL의 콘텐츠 가져오기",
    `· URL: ${SMS_FORWARD_URL}`,
    "· 방법: POST",
    "· 헤더: x-bisang-token = 아래 열쇠",
    "· 요청 본문: JSON, text = 단축어 입력(메시지)",
    "",
    "열쇠 (길게 눌러 복사):",
    token,
    "",
    "차량번호가 있는 문자만 버튼 배차로 열리고, 나머지 문자는 무시해요.",
  ].join("\n")
}
