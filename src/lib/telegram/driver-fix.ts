import type { DriverText } from "@/lib/telegram/driver-text"

/**
 * 같은 차량의 기사 문자가 다시 왔을 때(기사가 잘못 보내고 고쳐 보낸 경우) 무엇이 바뀌었는지.
 * 새 문자에 있는 값만 본다(새 문자에 전화가 없으면 전화는 그대로).
 */
export type DriverFields = {
  driverName: string | null
  phone: string | null
  driverAmount: number | null
  origin: string | null
  destination: string | null
}

export type DriverChange = {
  field: "name" | "phone" | "amount" | "route"
  label: string
  before: string
  after: string
}

const digits = (value: string) => value.replace(/\D/g, "")
const squash = (value: string) => value.replace(/\s/g, "")
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`

/** "01012345678" → "010-1234-5678" */
export function phoneLabel(phone: string): string {
  const d = digits(phone)
  return d.length === 11 ? `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}` : phone
}

export function driverChanges(before: DriverFields, after: DriverText): DriverChange[] {
  const out: DriverChange[] = []
  if (after.driverName && squash(after.driverName) !== squash(before.driverName ?? "")) {
    out.push({ field: "name", label: "이름", before: before.driverName ?? "없음", after: after.driverName })
  }
  if (after.phone && digits(after.phone) !== digits(before.phone ?? "")) {
    out.push({
      field: "phone",
      label: "전화",
      before: before.phone ? phoneLabel(before.phone) : "없음",
      after: phoneLabel(after.phone),
    })
  }
  if (after.driverAmount !== null && after.driverAmount !== before.driverAmount) {
    out.push({
      field: "amount",
      label: "기사 운임",
      before: before.driverAmount !== null ? won(before.driverAmount) : "없음",
      after: won(after.driverAmount),
    })
  }
  if (
    after.origin &&
    after.destination &&
    squash(`${after.origin}→${after.destination}`) !== squash(`${before.origin ?? ""}→${before.destination ?? ""}`)
  ) {
    out.push({
      field: "route",
      label: "경로",
      before: before.origin && before.destination ? `${before.origin}-${before.destination}` : "없음",
      after: `${after.origin}-${after.destination}`,
    })
  }
  return out
}

/** "전화: 010-1111-2222 → 010-3333-4444" 줄들 */
export function changeLines(changes: DriverChange[]): string[] {
  return changes.map((c) => `${c.label}: ${c.before} → ${c.after}`)
}
