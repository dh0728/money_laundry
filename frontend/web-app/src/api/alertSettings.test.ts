import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { ApiError, clearCsrf } from './common'
import {
  applyAlertSettingDraft, deleteAlertSettingDraft, fetchAlertSettings, saveAlertSettingDraft, validateAlertSetting,
} from './alertSettings'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// 쓰기 요청 앞의 CSRF 토큰 조회는 따로 답하고, Alert 생성 설정 API 호출만 센다.
let respond: () => Response
let fetcher: MockInstance<typeof fetch>
beforeEach(() => {
  clearCsrf()
  respond = () => json({})
  fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(url =>
    Promise.resolve(String(url) === '/api/auth/csrf' ? json({ headerName: 'X-XSRF-TOKEN', token: 'synthetic' }) : respond()))
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

const calls = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/')).map(([url, init]) =>
  ({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined }))

it('서버에 붙여 실행하면 조회 · 검증 · 초안 저장 · 삭제 · 적용을 API.md §12 의 주소로 보낸다', async () => {
  vi.stubEnv('VITE_API_MODE', 'live')
  const input = { method: 'SIMPLE_LINK' as const, params: { link_gap_us: 96 } }
  await fetchAlertSettings()
  await validateAlertSetting(input)
  await saveAlertSettingDraft(input)
  await applyAlertSettingDraft({ policyVersion: 'simple-0123456789ab', comment: '계좌 공유만으로 묶어 본다' })
  respond = () => new Response(null, { status: 204 })
  await expect(deleteAlertSettingDraft()).resolves.toBeUndefined()

  expect(calls()).toEqual([
    { url: '/api/v1/alert-settings', method: 'GET', body: undefined },
    { url: '/api/v1/alert-settings/validate', method: 'POST', body: input },
    { url: '/api/v1/alert-settings/draft', method: 'PUT', body: input },
    { url: '/api/v1/alert-settings/draft/apply', method: 'POST', body: { policyVersion: 'simple-0123456789ab', comment: '계좌 공유만으로 묶어 본다' } },
    { url: '/api/v1/alert-settings/draft', method: 'DELETE', body: undefined },
  ])
})

it('서버 없이 실행하면 기본 설정 하나를 보여 주고 요청을 보내지 않는다', async () => {
  const view = await fetchAlertSettings()
  expect(view).toMatchObject({ active: { method: 'ALGORITHM', policyVersion: 'block-pin-3', isDefault: true, status: 'ACTIVE' }, draft: null, history: [], canApply: false })
  expect(view.catalog.methods.map(method => method.key)).toEqual(['ALGORITHM', 'SIMPLE_LINK'])
  // 적용 중인 값은 카탈로그의 기본값과 같다(기본 설정)
  const algorithm = view.catalog.methods[0]
  expect(view.active.params).toEqual(Object.fromEntries(algorithm.fields.map(field => [field.key, field.default])))
  // 받은 응답을 고쳐도 샘플은 그대로다
  view.active.params.core_max = 2
  expect((await fetchAlertSettings()).active.params.core_max).toBe(64)
  expect(fetcher).not.toHaveBeenCalled()
})

it('서버 없이 실행하면 검증 · 초안 저장 · 삭제 · 적용을 거절한다', async () => {
  const input = { method: 'ALGORITHM' as const }
  for (const write of [
    () => validateAlertSetting(input), () => saveAlertSettingDraft(input), () => deleteAlertSettingDraft(),
    () => applyAlertSettingDraft({ policyVersion: 'block-pin-3', comment: '사유' }),
  ]) {
    const failure = await write().then(() => null, error => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure.problem).toMatchObject({ status: 403, code: 'SAMPLE_READ_ONLY' })
  }
  expect(fetcher).not.toHaveBeenCalled()
})
