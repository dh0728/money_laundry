import { describe, expect, it } from 'vitest'
import { createCsv } from './report-io'

describe('report exports', () => {
  it('quotes CSV fields, preserves Korean/newlines, and neutralizes spreadsheet formulas', () => {
    expect(createCsv(['판정', '사유'], [['정상', '쉼표, "인용"\n다음 줄'], ['=1+1', '  @SUM(A1)']])).toBe('\uFEFF"판정","사유"\r\n"정상","쉼표, ""인용""\n다음 줄"\r\n"\'=1+1","\'  @SUM(A1)"\r\n')
  })
})
