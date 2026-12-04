import { expect, it } from 'vitest'
import type { AlertSetting, AlertSettingCatalog, AlertSettingField, AlertSettingMethod } from '@/api/alertSettings'
import {
  changedCount, changedFromDefault, changeMethod, changesFrom, changeValue, choiceText, daysText, differingKeys, emptyKeys, fieldGroups, formFromSetting, formInput,
  formValues, methodOf, problemsByField, rangeText, resetToDefaults, sameAsSetting, settingTime, settingValueText, valueType,
} from './alert-settings-logic'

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
  // 입력 칸 옆에는 일수만 따로 적는다
  expect(daysText(hopLag, 336)).toBe('14일')
  expect(daysText(hopLag, 30)).toBe('')
  expect(daysText(hopLag, null)).toBe('')
  expect(daysText(coreMax, 48)).toBe('')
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

// ── 편집 ────────────────────────────────────────────────────────────────
const simple: AlertSettingMethod = {
  key: 'SIMPLE_LINK', label: '단순 계좌 연결', available: true, versionPrefix: 'simple', description: '',
  groups: [{ key: 'LINK', label: '연결' }],
  fields: [{ ...field('link_gap_us', 'LINK', 'HOURS', '시간', 168), min: 24, max: 336, choices: [24, 96, 168, 336] }, field('core_max', 'LINK', 'INTEGER', '건', 64)],
}
const catalog: AlertSettingCatalog = { schema: 1, defaultMethod: 'ALGORITHM', defaultPolicyVersion: 'block-pin-3', methods: [method, simple] }
const defaults = { core_max: 64, hop_lag_us: 168, span_max_us: 336, amount_ratio_percent: 80 }

it('편집은 그 설정의 값에서 시작하고 다른 방식은 기본값으로 채운다', () => {
  const form = formFromSetting(catalog, setting('ALGORITHM', { ...defaults, core_max: 32 }))
  expect(form.method).toBe('ALGORITHM')
  expect(formValues(form)).toEqual({ ...defaults, core_max: 32 })
  expect(form.values.SIMPLE_LINK).toEqual({ link_gap_us: 168, core_max: 64 })
  // 초안과 적용 중인 설정의 묶는 방식이 다르면, 적용 중인 방식의 값은 적용 중인 값으로 채운다
  const mixed = formFromSetting(catalog, setting('SIMPLE_LINK', { link_gap_us: 96, core_max: 64 }), setting('ALGORITHM', { ...defaults, core_max: 32 }))
  expect(formValues(mixed)).toEqual({ link_gap_us: 96, core_max: 64 })
  expect(mixed.values.ALGORITHM).toEqual({ ...defaults, core_max: 32 })
  // 묶는 방식이 같으면 고치는 설정(초안)의 값이 이긴다
  expect(formValues(formFromSetting(catalog, setting('ALGORITHM', { ...defaults, core_max: 32 }), setting('ALGORITHM', defaults))).core_max).toBe(32)
})

it('묶는 방식을 오가도 고치던 값이 남고, 기본값 되돌리기는 지금 방식만 되돌린다', () => {
  let form = formFromSetting(catalog, setting('ALGORITHM', defaults))
  form = changeValue(form, 'core_max', 32)
  form = changeValue(changeMethod(form, 'SIMPLE_LINK'), 'link_gap_us', 96)
  expect(formValues(form)).toEqual({ link_gap_us: 96, core_max: 64 })
  expect(formValues(changeMethod(form, 'ALGORITHM')).core_max).toBe(32)
  const reset = resetToDefaults(catalog, form)
  expect(formValues(reset)).toEqual({ link_gap_us: 168, core_max: 64 })
  expect(reset.values.ALGORITHM.core_max).toBe(32)
})

it('서버에 보낼 입력은 지금 방식의 값 전부이고, 빈 값이 있으면 만들지 않는다', () => {
  const form = changeValue(formFromSetting(catalog, setting('ALGORITHM', defaults)), 'core_max', 32)
  expect(formInput(catalog, form)).toEqual({ method: 'ALGORITHM', params: { ...defaults, core_max: 32 } })
  expect(formInput(catalog, changeMethod(form, 'SIMPLE_LINK'))).toEqual({ method: 'SIMPLE_LINK', params: { link_gap_us: 168, core_max: 64 } })
  const blank = changeValue(form, 'hop_lag_us', null)
  expect(emptyKeys(method, formValues(blank))).toEqual(['hop_lag_us'])
  expect(formInput(catalog, blank)).toBeNull()
})

it('고치고 있는 값이 저장된 설정과 같은지는 묶는 방식과 값 전부로 가린다', () => {
  const stored = setting('ALGORITHM', defaults)
  const form = formFromSetting(catalog, stored)
  expect(sameAsSetting(catalog, form, stored)).toBe(true)
  expect(sameAsSetting(catalog, changeValue(form, 'core_max', 32), stored)).toBe(false)
  expect(sameAsSetting(catalog, changeValue(form, 'core_max', null), stored)).toBe(false)
  // 값이 같아 보여도 묶는 방식이 다르면 다른 설정이다
  expect(sameAsSetting(catalog, changeMethod(form, 'SIMPLE_LINK'), stored)).toBe(false)
})

it('범위 · 선택지 · 숫자 꼴을 값의 종류에 맞게 적는다', () => {
  expect(rangeText({ ...coreMax, min: 2, max: 256 })).toBe('2 ~ 256건')
  expect(rangeText({ ...hopLag, min: 1, max: 720 })).toBe('1 ~ 720 시간')
  expect(simple.fields[0].choices?.map(choice => choiceText(simple.fields[0], choice))).toEqual(['1일', '4일', '7일', '14일'])
  expect(choiceText(hopLag, 30)).toBe('30 시간')
  expect(valueType(coreMax)).toBe('int')
  expect(valueType(field('context_score_min', 'CONTEXT', 'DECIMAL', '점수', 0.01))).toBe('decimal')
})

it('검증 문제를 값의 키별로 모은다', () => {
  const byField = problemsByField([
    { field: 'core_max', message: '범위 밖' }, { field: 'method', message: '묶는 방식을 골라야 합니다.' }, { field: 'core_max', message: '정수여야 함' },
  ])
  expect(byField.get('core_max')).toEqual(['범위 밖', '정수여야 함'])
  expect(byField.get('method')).toEqual(['묶는 방식을 골라야 합니다.'])
  expect(byField.get('span_max_us')).toBeUndefined()
})

it('적용하면 달라지는 값을 찾고, 묶는 방식이 바뀌면 값을 견주지 않는다', () => {
  const active = setting('ALGORITHM', defaults)
  const changes = changesFrom(catalog, setting('ALGORITHM', { ...defaults, core_max: 32, hop_lag_us: 96 }), active)
  expect(changes?.map(change => [change.field.key, change.from, change.to])).toEqual([['core_max', 64, 32], ['hop_lag_us', 168, 96]])
  expect(changesFrom(catalog, setting('SIMPLE_LINK', { link_gap_us: 96, core_max: 64 }), active)).toBeNull()
})
