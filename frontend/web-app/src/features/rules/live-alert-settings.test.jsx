import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/common';
import { fetchAlertSettings } from '@/api/alertSettings';
import { view as sampleView } from '@/mocks/alertSettingSample';
import { LiveAlertSettings } from './live-alert-settings';

// Alert 생성 설정 화면(조회). 서버 응답은 샘플(서버 카탈로그를 그대로 옮긴 것)에 초안과 지난 설정을 얹어 대신한다.
vi.mock('@/api/alertSettings', () => ({ fetchAlertSettings: vi.fn() }));

const part = name => within(screen.getByRole('region', { name }));
const row = (base, changes) => ({ ...base, ...changes });

let base;
beforeEach(async () => {
  base = await sampleView();
  vi.mocked(fetchAlertSettings).mockResolvedValue(base);
});
afterEach(() => vi.clearAllMocks());

it('적용 중인 기본 설정의 방식 · 정책 이름과 묶음별 값을 보여 준다', async () => {
  render(<LiveAlertSettings />);
  const active = within(await screen.findByRole('region', { name: '적용 중인 설정' }));
  expect(active.getByText('Alert 생성 알고리즘')).toBeInTheDocument();
  expect(active.getByText('block-pin-3')).toBeInTheDocument();
  // 처음부터 있는 기본 설정은 적용한 사람과 사유가 없다
  expect(active.queryByText('적용한 사람')).not.toBeInTheDocument();
  expect(active.getByText(/처음부터 적용돼 있는 설정입니다/)).toBeInTheDocument();
  expect(part('초안').getByText('저장된 초안이 없습니다.')).toBeInTheDocument();

  const values = part('적용 중인 값');
  expect(values.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent))
    .toEqual(['크기 · 기간 상한', '금액 흐름', '부채꼴', '모았다 뿌림', '허브 제외', '참고 거래']);
  const limit = within(values.getByRole('region', { name: '크기 · 기간 상한' }));
  expect(limit.getByText('Alert 하나의 최대 거래 수').nextElementSibling).toHaveTextContent('64건');
  expect(limit.getByText('Alert 하나의 최대 기간').nextElementSibling).toHaveTextContent('336 시간 (14일)');
  // 기본값 그대로면 표시를 붙이지 않는다
  expect(values.queryByText(/^기본값 /)).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: '초안의 값' })).not.toBeInTheDocument();
  expect(within(screen.getByRole('table', { name: '지난 설정' })).getByText(/지난 설정이 없습니다/)).toBeInTheDocument();
});

it('초안이 적용 중인 설정과 다르면 초안의 값을 따로 보이고 다른 값에 표시를 붙인다', async () => {
  const draft = row(base.active, {
    settingId: 3, status: 'DRAFT', policyVersion: 'alg-0123456789ab', isDefault: false, author: '관리자 A', savedAt: '2023-09-18T01:00:00Z',
    appliedAt: null, params: { ...base.active.params, core_max: 32 }, sameAsActive: false,
  });
  vi.mocked(fetchAlertSettings).mockResolvedValue({ ...base, draft });
  render(<LiveAlertSettings />);
  const card = within(await screen.findByRole('region', { name: '초안' }));
  expect(card.getByText('alg-0123456789ab')).toBeInTheDocument();
  expect(card.getByText('관리자 A')).toBeInTheDocument();
  expect(card.getByText('적용하기 전에는 Alert 생성에 쓰이지 않습니다.')).toBeInTheDocument();

  const limit = within(part('초안의 값').getByRole('region', { name: '크기 · 기간 상한' }));
  const coreMax = limit.getByText('Alert 하나의 최대 거래 수').nextElementSibling;
  expect(coreMax).toHaveTextContent('32건');
  expect(within(coreMax).getByText('기본값 64건')).toBeInTheDocument();
  expect(within(coreMax).getByText('적용 중과 다름')).toBeInTheDocument();
  // 같은 값에는 붙이지 않는다
  expect(within(limit.getByText('Alert 하나의 최대 기간').nextElementSibling).queryByText('적용 중과 다름')).not.toBeInTheDocument();
});

it('적용 중인 설정과 값이 같은 초안은 값을 따로 보이지 않고 적용할 수 없다고 알린다', async () => {
  const draft = row(base.active, { settingId: 3, status: 'DRAFT', author: '관리자 A', savedAt: '2023-09-18T01:00:00Z', appliedAt: null, sameAsActive: true });
  vi.mocked(fetchAlertSettings).mockResolvedValue({ ...base, draft });
  render(<LiveAlertSettings />);
  expect(await screen.findByText('적용 중인 설정과 값이 같아 적용할 수 없습니다.')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: '초안의 값' })).not.toBeInTheDocument();
});

it('단순 계좌 연결이 적용 중이면 그 방식의 값과 적용한 사람 · 사유, 지난 설정을 보여 준다', async () => {
  const active = row(base.active, {
    settingId: 2, method: 'SIMPLE_LINK', methodLabel: '단순 계좌 연결', policyVersion: 'simple-0123456789ab', isDefault: false,
    params: { link_gap_us: 96, core_max: 64, span_max_us: 336, hub_min_activity: 0, hub_window_us: 72 },
    appliedBy: '관리자 A', appliedAt: '2023-09-18T02:00:00Z', comment: '계좌 공유만으로 묶어 본다',
  });
  const retired = row(base.active, { status: 'RETIRED', retiredAt: '2023-09-18T02:00:00Z' });
  vi.mocked(fetchAlertSettings).mockResolvedValue({ ...base, active, history: [retired] });
  render(<LiveAlertSettings />);
  const card = within(await screen.findByRole('region', { name: '적용 중인 설정' }));
  expect(card.getByText('단순 계좌 연결')).toBeInTheDocument();
  expect(card.getByText('적용한 사람').nextElementSibling).toHaveTextContent('관리자 A');
  expect(card.getByText('사유').nextElementSibling).toHaveTextContent('계좌 공유만으로 묶어 본다');

  const values = part('적용 중인 값');
  expect(values.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['연결', '크기 · 기간 상한', '허브 제외']);
  const link = within(values.getByRole('region', { name: '연결' })).getByText('이웃한 두 씨앗의 최대 간격').nextElementSibling;
  expect(link).toHaveTextContent('96 시간 (4일)');
  expect(within(link).getByText('기본값 168 시간 (7일)')).toBeInTheDocument();

  const history = within(screen.getByRole('table', { name: '지난 설정' }));
  expect(history.getByText('block-pin-3').closest('tr')).toHaveTextContent('Alert 생성 알고리즘');
  expect(history.queryByText(/지난 설정이 없습니다/)).not.toBeInTheDocument();
});

it('불러오지 못하면 사유와 다시 시도를 보여 준다', async () => {
  vi.mocked(fetchAlertSettings).mockRejectedValueOnce(
    new ApiError({ type: 'about:blank', title: 'INTERNAL', status: 500, code: 'INTERNAL', detail: 'Alert 생성 설정을 읽는 중 오류가 났습니다.' }));
  render(<LiveAlertSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Alert 생성 설정을 읽는 중 오류가 났습니다.');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(await screen.findByRole('region', { name: '적용 중인 설정' })).toBeInTheDocument();
});
