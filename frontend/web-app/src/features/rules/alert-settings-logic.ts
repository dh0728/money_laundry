import type { AlertSetting, AlertSettingCatalog, AlertSettingField, AlertSettingGroup, AlertSettingMethod, AlertSettingParams } from '@/api/alertSettings'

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
