import { expect, it } from 'vitest'
import type { AlertSetting, AlertSettingField, AlertSettingMethod } from '@/api/alertSettings'
import { changedCount, changedFromDefault, differingKeys, fieldGroups, methodOf, settingTime, settingValueText } from './alert-settings-logic'

const field = (key: string, group: string, kind: AlertSettingField['kind'], unit: string, value: number): AlertSettingField =>
  ({ key, group, label: key, kind, unit, min: 0, max: 1000000, step: 1, default: value })
const method: AlertSettingMethod = {
  key: 'ALGORITHM', label: 'Alert 생성 알고리즘', available: true, versionPrefix: 'alg', description: '',
  groups: [{ key: 'LIMIT', label: '크기 · 기간 상한' }, { key: 'EMPTY', label: '값이 없는 묶음' }, { key: 'FLOW', label: '금액 흐름' }],
  fields: [
    field('core_max', 'LIMIT', 'INTEGER', '건', 64), field('hop_lag_us', 'FLOW', 'HOURS', '시간', 168),
    field('span_max_us', 'LIMIT', 'HOURS', '시간', 336), field('amount_ratio_percent', 'FLOW', 'RATIO_PERCENT', '%', 80),
  ],
}
const [coreMax, hopLag, , ratio] = method.fields
const setting = (methodKey: AlertSetting['method'], params: Record<string, number>) => ({ method: methodKey, params }) as AlertSetting

it('값을 묶음 순서대로 나누고 값이 없는 묶음은 뺀다', () => {
  expect(fieldGroups(method).map(entry => [entry.group.key, entry.fields.map(item => item.key)])).toEqual([
    ['LIMIT', ['core_max', 'span_max_us']], ['FLOW', ['hop_lag_us', 'amount_ratio_percent']],
  ])
  expect(methodOf({ schema: 1, defaultMethod: 'ALGORITHM', defaultPolicyVersion: 'block-pin-3', methods: [method] }, 'SIMPLE_LINK')).toBeUndefined()
})

it('값은 단위를 붙여 적고, 하루 단위로 떨어지는 시간에는 일수를 같이 적는다', () => {
  expect(settingValueText(coreMax, 64)).toBe('64건')
  expect(settingValueText(coreMax, 1000000)).toBe('1,000,000건')
  expect(settingValueText(ratio, 80)).toBe('80%')
  expect(settingValueText(hopLag, 168)).toBe('168 시간 (7일)')
  expect(settingValueText(hopLag, 6)).toBe('6 시간')
  expect(settingValueText(hopLag, 30)).toBe('30 시간')
  expect(settingValueText(field('context_score_min', 'CONTEXT', 'DECIMAL', '점수', 0.01), 0.01)).toBe('0.01 점수')
  expect(settingValueText(coreMax, undefined)).toBe('—')
})

it('기본값과 다른 값을 가려내고 센다', () => {
  expect(changedFromDefault(coreMax, 64)).toBe(false)
  expect(changedFromDefault(coreMax, 32)).toBe(true)
  expect(changedFromDefault(coreMax, undefined)).toBe(false)
  expect(changedCount(method, { core_max: 32, hop_lag_us: 168, span_max_us: 240, amount_ratio_percent: 80 })).toBe(2)
})

it('두 설정에서 값이 다른 키를 찾고, 묶는 방식이 다르면 견주지 않는다', () => {
  const active = setting('ALGORITHM', { core_max: 64, hop_lag_us: 168 })
  expect(differingKeys(setting('ALGORITHM', { core_max: 32, hop_lag_us: 168 }), active)).toEqual(new Set(['core_max']))
  expect(differingKeys(setting('ALGORITHM', { core_max: 64, hop_lag_us: 168 }), active)).toEqual(new Set())
  expect(differingKeys(setting('SIMPLE_LINK', { core_max: 64 }), active)).toBeNull()
})

it('시각은 한국 시간으로 적고, 없거나 읽을 수 없으면 빈 글자다', () => {
  expect(settingTime('2023-09-17T00:00:00Z')).toMatch(/2023\. 9\. 17\..*9:00 KST$/)
  expect(settingTime(null)).toBe('')
  expect(settingTime('어제')).toBe('')
})
