import { expect, it } from 'vitest'
import { isRuleId } from './rules-logic'

it('recognizes rule numbers of three or more digits', () => {
  expect(isRuleId('RULE-001')).toBe(true)
  expect(isRuleId('RULE-1000')).toBe(true)
  expect(isRuleId('RULE-12')).toBe(false)
  expect(isRuleId(12)).toBe(false)
})
