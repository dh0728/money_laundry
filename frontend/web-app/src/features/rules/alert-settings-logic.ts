import type {
  AlertMethodKey, AlertSetting, AlertSettingCatalog, AlertSettingField, AlertSettingGroup, AlertSettingInput, AlertSettingMethod, AlertSettingParams,
  AlertSettingProblem,
} from '@/api/alertSettings'

// Alert 생성 설정 화면의 계산. 화면(live-alert-settings)은 여기서 만든 값만 그린다.
// 값은 서버가 준 화면 단위(시간 수, %) 그대로 다룬다.

/** 묶는 방식. 카탈로그에 없는 키면 undefined */
export const methodOf = (catalog: AlertSettingCatalog, key: string): AlertSettingMethod | undefined =>
  catalog.methods.find(method => method.key === key)

/** 값을 묶음 순서대로 나눈다. 값이 하나도 없는 묶음은 뺀다 */
export function fieldGroups(method: AlertSettingMethod): { group: AlertSettingGroup; fields: AlertSettingField[] }[] {
  return method.groups.map(group => ({ group, fields: method.fields.filter(field => field.group === group.key) }))
    .filter(entry => entry.fields.length > 0)
}

const numberFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 4 })

/** "64건" · "80%" · "336 시간 (14일)" · "0.01 점수". 값이 없으면 "—". 하루 단위로 떨어지는 시간은 일수를 같이 적는다 */
export function settingValueText(field: AlertSettingField, value: number | null | undefined): string {
  if (value == null) return '—'
  const text = `${numberFormat.format(value)}${field.unit.length > 1 ? ' ' : ''}${field.unit}`
  return field.kind === 'HOURS' && value >= 24 && value % 24 === 0 ? `${text} (${numberFormat.format(value / 24)}일)` : text
}

/** 시간 값 옆에 적는 일수. 하루 단위로 떨어지는 시간만 "14일" 이고 그 밖에는 빈 글자다 */
export const daysText = (field: AlertSettingField, value: number | null | undefined): string =>
  field.kind === 'HOURS' && value != null && value >= 24 && value % 24 === 0 ? `${numberFormat.format(value / 24)}일` : ''

/** 카탈로그 기본값과 다른 값인가. 값이 없으면 다르다고 보지 않는다 */
export const changedFromDefault = (field: AlertSettingField, value: number | null | undefined): boolean =>
  value != null && value !== field.default

/** 기본값과 다른 값의 수 */
export const changedCount = (method: AlertSettingMethod, params: AlertSettingParams): number =>
  method.fields.filter(field => changedFromDefault(field, params[field.key])).length

/** 두 설정에서 값이 다른 키. 묶는 방식이 다르면 값을 견줄 수 없어 null 이다 */
export function differingKeys(setting: AlertSetting, other: AlertSetting): Set<string> | null {
  if (setting.method !== other.method) return null
  const keys = new Set([...Object.keys(setting.params), ...Object.keys(other.params)])
  return new Set([...keys].filter(key => setting.params[key] !== other.params[key]))
}

const timeFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })

/** "2023. 9. 17. 오전 9:00 KST". 시각이 없거나 읽을 수 없으면 빈 글자 */
export function settingTime(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? `${timeFormat.format(date)} KST` : ''
}

// ── 편집 ────────────────────────────────────────────────────────────────
/** 화면에서 고치는 값. 칸이 비었으면 null 이다 */
export type SettingValues = Record<string, number | null>
/** 고치고 있는 설정. 묶는 방식을 오가도 고치던 값이 남게 방식마다 값을 따로 둔다(키는 묶는 방식) */
export type SettingForm = { method: AlertMethodKey; values: Record<string, SettingValues> }

export const defaultValues = (method: AlertSettingMethod): SettingValues =>
  Object.fromEntries(method.fields.map(field => [field.key, field.default]))

/**
 * 설정 한 줄에서 편집을 시작한다. 그 설정의 방식은 그 값으로 채운다.
 * 다른 방식은 기본값으로 채우되, 적용 중인 설정(active)이 그 방식이면 적용 중인 값으로 채운다.
 * 그래서 초안과 적용 중인 설정의 묶는 방식이 달라도, 방식을 바꿔 보면 적용 중인 값에서 시작한다.
 */
export function formFromSetting(catalog: AlertSettingCatalog, setting: AlertSetting, active?: AlertSetting): SettingForm {
  const values: Record<string, SettingValues> = Object.fromEntries(catalog.methods.map(method => [method.key, defaultValues(method)]))
  for (const source of active && active.method !== setting.method ? [active, setting] : [setting]) {
    const method = methodOf(catalog, source.method)
    if (method) for (const field of method.fields) {
      const value = source.params[field.key]
      if (value != null) values[method.key][field.key] = value
    }
  }
  return { method: setting.method, values }
}

/** 지금 고른 방식의 값 */
export const formValues = (form: SettingForm): SettingValues => form.values[form.method] ?? {}

export const changeValue = (form: SettingForm, key: string, value: number | null): SettingForm =>
  ({ ...form, values: { ...form.values, [form.method]: { ...formValues(form), [key]: value } } })

export const changeMethod = (form: SettingForm, method: AlertMethodKey): SettingForm => ({ ...form, method })

/** 지금 고른 방식의 값을 카탈로그 기본값으로 되돌린다. 다른 방식의 값은 그대로 둔다 */
export function resetToDefaults(catalog: AlertSettingCatalog, form: SettingForm): SettingForm {
  const method = methodOf(catalog, form.method)
  return method ? { ...form, values: { ...form.values, [form.method]: defaultValues(method) } } : form
}

/** 비어 있는 값의 키 */
export const emptyKeys = (method: AlertSettingMethod, values: SettingValues): string[] =>
  method.fields.filter(field => values[field.key] == null).map(field => field.key)

/** 서버에 보낼 입력. 빈 값이 있으면 보내지 않는다(null). 안 보낸 값은 서버가 기본값으로 채우기 때문이다 */
export function formInput(catalog: AlertSettingCatalog, form: SettingForm): AlertSettingInput | null {
  const method = methodOf(catalog, form.method)
  if (!method) return null
  const values = formValues(form)
  const params: AlertSettingParams = {}
  for (const field of method.fields) {
    const value = values[field.key]
    if (value == null) return null
    params[field.key] = value
  }
  return { method: method.key, params }
}

/** 고치고 있는 값이 그 설정과 같은가(묶는 방식과 값 전부) */
export function sameAsSetting(catalog: AlertSettingCatalog, form: SettingForm, setting: AlertSetting): boolean {
  const method = methodOf(catalog, form.method)
  if (!method || form.method !== setting.method) return false
  const values = formValues(form)
  return method.fields.every(field => values[field.key] === setting.params[field.key])
}

/** 넣을 수 있는 범위. "2 ~ 256건" · "1 ~ 720 시간" */
export const rangeText = (field: AlertSettingField): string =>
  `${numberFormat.format(field.min)} ~ ${numberFormat.format(field.max)}${field.unit.length > 1 ? ' ' : ''}${field.unit}`

/** 선택지의 글자. 하루 단위로 떨어지는 시간은 "7일" 로 적는다 */
export const choiceText = (field: AlertSettingField, value: number): string =>
  field.kind === 'HOURS' && value >= 24 && value % 24 === 0 ? `${numberFormat.format(value / 24)}일` : settingValueText(field, value)

/** 숫자 칸의 꼴. 점수만 소수이고 나머지는 정수다 */
export const valueType = (field: AlertSettingField): 'int' | 'decimal' => (field.kind === 'DECIMAL' ? 'decimal' : 'int')

/** 검증 문제를 값의 키별로 모은다. 묶는 방식 자체의 문제는 키 method 아래에 있다 */
export function problemsByField(problems: AlertSettingProblem[]): Map<string, string[]> {
  const byField = new Map<string, string[]>()
  for (const problem of problems) byField.set(problem.field, [...(byField.get(problem.field) ?? []), problem.message])
  return byField
}

/** 그 설정이 견주는 설정(적용 중인 설정)과 달라지는 값. 묶는 방식이 다르거나 모르는 방식이면 견줄 수 없어 null 이다 */
export function changesFrom(catalog: AlertSettingCatalog, setting: AlertSetting, base: AlertSetting):
  { field: AlertSettingField; from: number | undefined; to: number | undefined }[] | null {
  const method = methodOf(catalog, setting.method)
  if (!method || setting.method !== base.method) return null
  return method.fields.filter(field => setting.params[field.key] !== base.params[field.key])
    .map(field => ({ field, from: base.params[field.key], to: setting.params[field.key] }))
}
