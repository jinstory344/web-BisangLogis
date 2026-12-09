import { afterEach, describe, expect, it, vi } from "vitest"

import { isConnectionReset, retryFetch } from "./retry-fetch"

function reset() {
  return Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })
}

describe("retryFetch", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("연결이 끊긴 경우만 한 번 더 보낸다", async () => {
    const ok = new Response("ok")
    const mock = vi.fn().mockRejectedValueOnce(reset()).mockResolvedValueOnce(ok)
    vi.stubGlobal("fetch", mock)
    expect(await retryFetch("https://x")).toBe(ok)
    expect(mock).toHaveBeenCalledTimes(2)
  })

  it("다른 오류는 그대로", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")))
    await expect(retryFetch("https://x")).rejects.toThrow("boom")
    expect(isConnectionReset(new TypeError("fetch failed"))).toBe(false)
    expect(isConnectionReset(reset())).toBe(true)
  })
})
