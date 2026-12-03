import { deleteJson, getJson, postJson, putJson, type IsoDateTime } from './common'

// Alert 생성 설정 API (API.md §12 "Alert 생성 설정"). 씨앗을 Alert 로 묶는 방식과 그 값이다.
// 초안으로 저장한 뒤 적용한다. 적용 중인 설정은 늘 하나, 초안은 하나까지다. 조회 · 검증은 모두, 초안 저장 · 삭제 · 적용은 관리자만 한다.
// 값(params)은 화면 단위다: 시간은 시간 수, 비율은 %. 서버가 저장할 때 워커의 단위로 바꾼다.

export type AlertMethodKey = 'ALGORITHM' | 'SIMPLE_LINK'

// ── 카탈로그: 묶는 방식마다 바꿀 수 있는 값 ─────────────────────────────
export type AlertSettingField = {
  key: string
  group: string
  label: string
  /** HOURS 는 시간 수, RATIO_PERCENT 는 % */
  kind: 'INTEGER' | 'HOURS' | 'DECIMAL' | 'RATIO_PERCENT'
  unit: string
  min: number
  max: number
  step: number
  default: number
  /** 있으면 이 값 가운데서만 고른다(단순 계좌 연결의 시간 제한) */
  choices?: number[]
  /** 저장할 때 이 값이 나뉘어 들어가는 워커 쪽 키(금액 비 하한 → ratio_num · ratio_den). 화면은 쓰지 않는다 */
  stores?: string[]
  description?: string
}
export type AlertSettingGroup = { key: string; label: string; description?: string }
/** 값 사이의 규칙. left 가 right 보다 작으면 안 된다 */
export type AlertSettingRule = { left: string; cmp: 'GTE'; right: string; message: string }
export type AlertSettingMethod = {
  key: AlertMethodKey
  label: string
  available: boolean
  note?: string
  /** 정책 이름의 앞머리(alg · simple) */
  versionPrefix: string
  description: string
  groups: AlertSettingGroup[]
  fields: AlertSettingField[]
  rules?: AlertSettingRule[]
}
export type AlertSettingCatalog = {
  schema: number
  defaultMethod: AlertMethodKey
  /** 값이 전부 기본값일 때의 정책 이름 */
  defaultPolicyVersion: string
  methods: AlertSettingMethod[]
}

// ── 설정 한 줄 ──────────────────────────────────────────────────────────
export type AlertSettingParams = Record<string, number>
export type AlertSetting = {
  settingId: number
  method: AlertMethodKey
  methodLabel: string
  params: AlertSettingParams
  /** 이 설정으로 만든 Alert 의 근거에 남는 정책 이름. 값이 같으면 이름이 같다 */
  policyVersion: string
  isDefault: boolean
  status: 'DRAFT' | 'ACTIVE' | 'RETIRED'
  /** 처음부터 있는 기본 설정은 저장한 사람 · 적용한 사람 · 사유가 없다 */
  author: string | null
  savedAt: IsoDateTime | null
  comment: string | null
  appliedBy: string | null
  appliedAt: IsoDateTime | null
  retiredAt: IsoDateTime | null
}
/** 초안. 적용 중인 설정과 값이 같으면 적용할 수 없다 */
export type AlertSettingDraft = AlertSetting & { sameAsActive: boolean }
export type AlertSettingView = {
  catalog: AlertSettingCatalog
  active: AlertSetting
  draft: AlertSettingDraft | null
  /** 지난 설정. 최근에 물러난 것부터 50줄까지 */
  history: AlertSetting[]
  /** 관리자인가. 아니면 보기만 한다 */
  canApply: boolean
}

export type AlertSettingInput = { method: AlertMethodKey; params?: AlertSettingParams }
export type AlertSettingProblem = { field: string; message: string }
export type AlertSettingCheck = {
  ok: boolean
  /** field 는 값의 키이고, 묶는 방식 자체의 문제면 method 다 */
  problems: AlertSettingProblem[]
  /** 안 준 값을 기본값으로 채운 것 */
  params: AlertSettingParams
  /** ok 가 false 면 아래 셋은 null */
  policyVersion: string | null
  isDefault: boolean | null
  sameAsActive: boolean | null
}

const silent = { silent: true }
const path = '/api/v1/alert-settings'

// 서버 없이 실행하면(VITE_API_MODE 가 live 가 아니면) 기본 설정 하나를 보여 주는 샘플 응답으로 뜬다(@/mocks/alertSettingSample).
// 샘플은 보기만 한다. 검증 · 초안 저장 · 삭제 · 적용은 거절한다.
const sampleMode = () => import.meta.env.VITE_API_MODE !== 'live'
const sample = () => import('@/mocks/alertSettingSample')
const refused = <T>(): Promise<T> => sample().then(source => source.refuse())

export const fetchAlertSettings = () => sampleMode() ? sample().then(source => source.view()) : getJson<AlertSettingView>(path)
/** 저장 없이 검증한다. 저장하면 붙을 정책 이름과, 적용 중인 설정과 같은지도 같이 온다 */
export const validateAlertSetting = (input: AlertSettingInput) =>
  sampleMode() ? refused<AlertSettingCheck>() : postJson<AlertSettingCheck>(`${path}/validate`, input, silent)
/** 초안 저장. 초안이 없으면 만들고 있으면 고쳐 쓴다. 검증을 통과하지 못하면 400 */
export const saveAlertSettingDraft = (input: AlertSettingInput) =>
  sampleMode() ? refused<AlertSettingView>() : putJson<AlertSettingView>(`${path}/draft`, input, silent)
/** 초안 삭제. 초안이 없으면 404 */
export const deleteAlertSettingDraft = () =>
  sampleMode() ? refused<void>() : deleteJson(`${path}/draft`, silent)
/** 초안 적용. policyVersion 은 화면이 보고 있던 초안의 것이고 저장된 초안과 다르면 409. 사유(comment)가 비면 400 */
export const applyAlertSettingDraft = (input: { policyVersion: string; comment: string }) =>
  sampleMode() ? refused<AlertSettingView>() : postJson<AlertSettingView>(`${path}/draft/apply`, input, silent)
