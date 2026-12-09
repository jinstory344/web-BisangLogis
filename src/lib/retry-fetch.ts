/**
 * 연결이 순간 끊긴 경우(ECONNRESET 등, 오래 쉰 연결을 다시 쓸 때 가끔 생김)만 한 번 더 보내는 fetch.
 * 서버가 답을 준 경우(4xx·5xx 포함)는 그대로 돌려준다.
 */
const RETRY_CODES = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "UND_ERR_SOCKET", "ECONNREFUSED"])

export function isConnectionReset(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false
  const cause = (error as { cause?: { code?: string } }).cause
  return Boolean(cause?.code && RETRY_CODES.has(cause.code))
}

export const retryFetch: typeof fetch = async (input, init) => {
  try {
    return await fetch(input, init)
  } catch (error) {
    if (!isConnectionReset(error)) throw error
    await new Promise((resolve) => setTimeout(resolve, 150))
    return fetch(input, init)
  }
}
