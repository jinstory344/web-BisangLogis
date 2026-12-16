import "server-only"

import { readFile } from "node:fs/promises"
import path from "node:path"

import ExcelJS from "exceljs"

import type { LedgerRow, LedgerTotals } from "@/lib/client-ledger"

/**
 * 거래처 원장 엑셀: 사용자가 보내던 마감원장(src/lib/templates/client-ledger.xlsx)을 그대로 열어 칸만 채운다.
 * 양식: C4 거래처명 · G4 사업자번호 · C5 거래기간 · 8행부터 30줄(순번·날짜·출발지·도착지·물량·공급가액·세액·합계·비고)
 *       · 38행 총 합계금액. 30건이 넘으면 줄을 늘린다.
 * 수식에 계산된 값도 함께 넣는다 — 아이폰 미리보기는 수식을 다시 계산하지 않아서 값이 없으면 빈칸으로 보인다.
 */
const TEMPLATE = path.join(process.cwd(), "src/lib/templates/client-ledger.xlsx")
const FIRST = 8
const BASE_ROWS = 30

export async function buildClientLedgerXlsx(input: {
  clientName: string
  bizNo: string
  period: string
  rows: readonly LedgerRow[]
  totals: LedgerTotals
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  const template = await readFile(TEMPLATE)
  await wb.xlsx.load(template.buffer.slice(template.byteOffset, template.byteOffset + template.byteLength) as ArrayBuffer)
  const ws = wb.worksheets[0]

  ws.getCell("C4").value = input.clientName
  ws.getCell("G4").value = input.bizNo
  ws.getCell("C5").value = input.period

  const extra = Math.max(0, input.rows.length - BASE_ROWS)
  if (extra > 0) ws.duplicateRow(FIRST + BASE_ROWS - 1, extra, true)
  const count = BASE_ROWS + extra
  const last = FIRST + count - 1
  const totalRow = last + 1

  // 양식 아래쪽 줄들은 칸 서식이 제각각(물량이 ₩, 합계가 숫자만)이라 날짜·물량·금액 칸을 첫 줄 서식으로 맞춘다
  const formats = Object.fromEntries(
    ["B", "E", "F", "G", "H"].map((col) => [col, ws.getCell(`${col}${FIRST}`).numFmt])
  )
  for (let i = 0; i < count; i++) {
    const r = FIRST + i
    for (const [col, fmt] of Object.entries(formats)) {
      // 칸끼리 서식 객체를 같이 쓰는 경우가 있어 새 객체로 바꿔 끼운다(그냥 고치면 다른 칸까지 바뀜)
      const cell = ws.getCell(`${col}${r}`)
      cell.style = { ...cell.style, numFmt: fmt }
    }
    const row = input.rows[i]
    ws.getCell(`A${r}`).value = i + 1
    if (!row) {
      for (const col of ["B", "C", "D", "E", "F", "G", "H", "I"]) ws.getCell(`${col}${r}`).value = null
      continue
    }
    const [y, m, d] = row.date.split("-").map(Number)
    ws.getCell(`B${r}`).value = new Date(Date.UTC(y, m - 1, d))
    ws.getCell(`C${r}`).value = row.origin
    ws.getCell(`D${r}`).value = row.destination
    ws.getCell(`E${r}`).value = row.pallets
    ws.getCell(`F${r}`).value = row.supply
    ws.getCell(`G${r}`).value = { formula: `F${r}/10`, result: row.tax }
    ws.getCell(`H${r}`).value = { formula: `SUM(F${r}:G${r})`, result: row.total }
    ws.getCell(`I${r}`).value = null
  }

  ws.getCell(`F${totalRow}`).value = { formula: `SUM(F${FIRST}:F${last})`, result: input.totals.supply }
  ws.getCell(`G${totalRow}`).value = { formula: `SUM(G${FIRST}:G${last})`, result: input.totals.tax }
  ws.getCell(`H${totalRow}`).value = { formula: `SUM(H${FIRST}:H${last})`, result: input.totals.total }
  ws.pageSetup.printArea = `A1:I${totalRow}`

  return Buffer.from(await wb.xlsx.writeBuffer())
}
