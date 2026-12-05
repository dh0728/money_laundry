import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/common';
import {
  applyAlertSettingDraft, deleteAlertSettingDraft, fetchAlertSettings, saveAlertSettingDraft, validateAlertSetting,
} from '@/api/alertSettings';
import { view as sampleView } from '@/mocks/alertSettingSample';
import { LiveAlertSettings } from './live-alert-settings';

// Alert 생성 설정 화면. 서버 응답은 샘플(서버 카탈로그를 그대로 옮긴 것)에 초안과 지난 설정을 얹어 대신한다.
// 샘플은 관리자가 아닌 사람이 본 것(보기만)이고, 관리자의 화면은 canApply 를 켜서 만든다.
vi.mock('@/api/alertSettings', () => ({
  fetchAlertSettings: vi.fn(), validateAlertSetting: vi.fn(), saveAlertSettingDraft: vi.fn(), deleteAlertSettingDraft: vi.fn(), applyAlertSettingDraft: vi.fn(),
}));

const part = name => within(screen.getByRole('region', { name }));
const row = (base, changes) => ({ ...base, ...changes });

const button = name => screen.getByRole('button', { name });
const problem = (status, code, detail) => new ApiError({ type: 'about:blank', title: code, status, code, detail });
// 아직 검증을 한 번도 묻지 않았으면 undefined 다(기다리는 동안 다시 본다)
const lastChecked = () => vi.mocked(validateAlertSetting).mock.calls.at(-1)?.[0];
const coreMaxLabel = 'Alert 하나의 최대 거래 수';

let base;
/** 서버 검증의 답. 적용 중인 기본 설정과 값이 같으면 기본 설정이고, 아니면 값에서 만든 정책 이름이 붙는다. */
const checked = input => {
  const same = input.method === 'ALGORITHM' && Object.entries(base.active.params).every(([key, value]) => input.params[key] === value);
  return { ok: true, problems: [], params: input.params, isDefault: same, sameAsActive: same,
    policyVersion: same ? 'block-pin-3' : input.method === 'ALGORITHM' ? 'alg-0123456789ab' : 'simple-0123456789ab' };
};
/** 최대 거래 수만 32 로 고쳐 저장한 초안 */
const savedDraft = () => row(base.active, {
  settingId: 3, status: 'DRAFT', policyVersion: 'alg-0123456789ab', isDefault: false, author: '관리자 A', savedAt: '2023-09-18T01:00:00Z',
  appliedAt: null, params: { ...base.active.params, core_max: 32 }, sameAsActive: false,
});

beforeEach(async () => {
  // jsdom 에는 scrollIntoView 가 없다. 선택 상자(Radix Select)는 열릴 때 고른 항목으로 스크롤한다.
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  base = await sampleView();
  vi.mocked(fetchAlertSettings).mockResolvedValue(base);
  vi.mocked(validateAlertSetting).mockImplementation(input => Promise.resolve(checked(input)));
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
  // 관리자가 아니면 보기만 한다: 고치는 칸도 버튼도 없고 검증도 묻지 않는다
  expect(screen.queryByRole('region', { name: '설정 고치기' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument();
  expect(validateAlertSetting).not.toHaveBeenCalled();
  // 상단 메뉴에 없는 화면이라 룰 만들기로 돌아가는 버튼을 둔다
  expect(screen.getByRole('link', { name: '룰 만들기로' })).toHaveAttribute('href', '/rules/new');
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
  // 값 칸 옆의 안내 칸에 기본값과 적용 중인 설정과의 차이를 적는다
  expect(within(coreMax.nextElementSibling).getByText('기본값 64건')).toBeInTheDocument();
  expect(within(coreMax.nextElementSibling).getByText('적용 중과 다름')).toBeInTheDocument();
  // 같은 값에는 붙이지 않는다
  expect(limit.getByText('Alert 하나의 최대 기간').nextElementSibling.nextElementSibling).toBeEmptyDOMElement();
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
  expect(within(link.nextElementSibling).getByText('기본값 168 시간 (7일)')).toBeInTheDocument();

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

// ── 관리자: 고치기 · 초안 · 적용 ─────────────────────────────────────────
// jsdom 에는 <dialog> 의 showModal · close 가 없다
function withDialog(run) {
  const dialogApi = { showModal: HTMLDialogElement.prototype.showModal, close: HTMLDialogElement.prototype.close };
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  return run().finally(() => Object.assign(HTMLDialogElement.prototype, dialogApi));
}

const adminEditor = async view => {
  vi.mocked(fetchAlertSettings).mockResolvedValue({ ...base, canApply: true, ...view });
  render(<LiveAlertSettings />);
  return within(await screen.findByRole('region', { name: '설정 고치기' }));
};

it('관리자는 값을 고쳐 검증을 받고 초안으로 저장한다', async () => {
  const editor = await adminEditor();
  // 처음에는 적용 중인 설정과 같아 저장할 것도 적용할 것도 없다
  await waitFor(() => expect(part('확인 결과').getByText('적용 중인 설정과 같은 값입니다.')).toBeInTheDocument(), { timeout: 3000 });
  expect(lastChecked()).toEqual({ method: 'ALGORITHM', params: base.active.params });
  expect(button('초안 저장')).toBeDisabled();
  expect(button('초안 저장')).toHaveAttribute('title', '적용 중인 설정과 같은 값입니다.');
  expect(button('적용')).toHaveAttribute('title', '저장된 초안이 없습니다.');
  expect(button('초안 삭제')).toBeDisabled();
  expect(screen.getByRole('link', { name: '룰 만들기로' })).toHaveAttribute('href', '/rules/new');

  // 값을 고치면 0.3초 모아서 값 전부를 검증에 보낸다
  fireEvent.change(editor.getByLabelText(coreMaxLabel), { target: { value: '32' } });
  await waitFor(() => expect(lastChecked()).toEqual({ method: 'ALGORITHM', params: { ...base.active.params, core_max: 32 } }), { timeout: 3000 });
  // 달라진 값의 안내 칸에는 기본값 대신 적용 중인 값을 보인다. 시간 값 옆에는 일수를 적는다
  expect(editor.getByText('적용 중 64건')).toBeInTheDocument();
  expect(editor.getByLabelText(coreMaxLabel).closest('dd').nextElementSibling).not.toHaveTextContent('기본값');
  const span = editor.getByLabelText('Alert 하나의 최대 기간').closest('dd');
  expect(span).toHaveTextContent('= 14일');
  expect(span.nextElementSibling).toHaveTextContent('24 ~ 720 시간');
  expect(span.nextElementSibling).toHaveTextContent('기본값 336 시간 (14일)');
  await waitFor(() => expect(part('확인 결과').getByText('alg-0123456789ab')).toBeInTheDocument(), { timeout: 3000 });

  const draft = savedDraft();
  vi.mocked(saveAlertSettingDraft).mockResolvedValue({ ...base, canApply: true, draft });
  await waitFor(() => expect(button('초안 저장')).toBeEnabled());
  fireEvent.click(button('초안 저장'));
  expect(await screen.findByText(/초안을 저장했습니다/)).toBeInTheDocument();
  expect(saveAlertSettingDraft).toHaveBeenCalledWith({ method: 'ALGORITHM', params: { ...base.active.params, core_max: 32 } });
  // 저장한 값이 초안이 됐다. 다시 저장할 것은 없고 적용 · 삭제를 할 수 있다
  expect(part('초안').getByText('alg-0123456789ab')).toBeInTheDocument();
  expect(editor.getByLabelText(coreMaxLabel)).toHaveValue('32');
  expect(button('초안 저장')).toHaveAttribute('title', '저장된 초안과 같은 값입니다.');
  await waitFor(() => expect(button('적용')).toBeEnabled());
  expect(button('초안 삭제')).toBeEnabled();
});

it('검증이 준 문제는 그 값 아래에 보이고, 빈 값은 검증에 보내지 않으며, 초기화하면 저장된 값으로 돌아간다', async () => {
  const rangeProblem = 'Alert 하나의 최대 거래 수: 2 이상 256 이하의 정수여야 합니다.';
  vi.mocked(validateAlertSetting).mockImplementation(input => Promise.resolve(input.params.core_max > 256
    ? { ok: false, problems: [{ field: 'core_max', message: rangeProblem }], params: input.params, policyVersion: null, isDefault: null, sameAsActive: null }
    : checked(input)));
  const editor = await adminEditor();
  fireEvent.change(editor.getByLabelText(coreMaxLabel), { target: { value: '999' } });
  expect(await editor.findByText(rangeProblem, {}, { timeout: 3000 })).toBeInTheDocument();
  expect(part('확인 결과').getByText(/고쳐야 할 곳이 1개 있습니다/)).toBeInTheDocument();
  expect(button('초안 저장')).toHaveAttribute('title', '고쳐야 할 값이 있습니다.');

  const asked = vi.mocked(validateAlertSetting).mock.calls.length;
  fireEvent.change(editor.getByLabelText(coreMaxLabel), { target: { value: '' } });
  expect(editor.getByText('값을 입력해 주세요.')).toBeInTheDocument();
  expect(part('확인 결과').getByText(/비어 있는 값이 1개 있습니다/)).toBeInTheDocument();
  expect(button('초안 저장')).toHaveAttribute('title', '비어 있는 값이 있습니다.');
  await act(() => new Promise(resolve => { setTimeout(resolve, 400); }));
  expect(validateAlertSetting).toHaveBeenCalledTimes(asked);

  // 칸에서 나오면(버튼을 누르면 칸에서 나온다) 적던 글자를 버리고 값을 다시 보여 준다
  fireEvent.blur(editor.getByLabelText(coreMaxLabel));
  fireEvent.click(button('초기화'));
  expect(editor.getByLabelText(coreMaxLabel)).toHaveValue('64');
  expect(editor.queryByText('값을 입력해 주세요.')).not.toBeInTheDocument();
  expect(button('초기화')).toBeDisabled();
});

it('묶는 방식을 바꾸면 그 방식의 값으로 바뀌고, 시간 제한은 정해진 것 가운데서 고른다', async () => {
  const editor = await adminEditor();
  fireEvent.keyDown(editor.getByRole('combobox', { name: '묶는 방식' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: '단순 계좌 연결' }));
  await waitFor(() => expect(lastChecked()).toEqual({
    method: 'SIMPLE_LINK', params: { link_gap_us: 168, core_max: 64, span_max_us: 336, hub_min_activity: 512, hub_window_us: 72 },
  }), { timeout: 3000 });
  expect(editor.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['연결', '크기 · 기간 상한', '허브 제외']);
  // 묶는 방식이 다르면 값을 견주지 않고 적용 중인 방식만 알린다
  expect(editor.getByText('적용 중 Alert 생성 알고리즘')).toBeInTheDocument();
  expect(editor.queryByText(/^적용 중 \d/)).not.toBeInTheDocument();
  expect(within(part('적용 중인 값').getByRole('region', { name: '금액 흐름' })).getByText('금액 비 하한').nextElementSibling).toHaveTextContent('80%');

  fireEvent.keyDown(editor.getByRole('combobox', { name: '이웃한 두 씨앗의 최대 간격' }), { key: 'ArrowDown' });
  expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual(['1일', '4일', '7일', '14일']);
  fireEvent.click(screen.getByRole('option', { name: '4일' }));
  await waitFor(() => expect(lastChecked().params.link_gap_us).toBe(96), { timeout: 3000 });
});

it('적용은 확인 창에서 바뀌는 값을 보여 주고, 사유와 초안의 정책 이름을 보낸다', () => withDialog(async () => {
  const draft = savedDraft();
  const editor = await adminEditor({ draft });
  // 초안이 있으면 초안의 값에서 고치기 시작한다
  expect(editor.getByLabelText(coreMaxLabel)).toHaveValue('32');
  fireEvent.click(button('적용'));
  const dialog = within(screen.getByRole('dialog', { name: '설정 적용' }));
  expect(within(dialog.getByRole('list', { name: '바뀌는 값' })).getByRole('listitem')).toHaveTextContent('Alert 하나의 최대 거래 수 · 64건 → 32건');
  expect(dialog.getByText(/동결됩니다/)).toBeInTheDocument();
  // 사유가 없으면 확인할 수 없다
  expect(dialog.getByRole('button', { name: '적용 확인' })).toBeDisabled();
  fireEvent.change(dialog.getByLabelText('사유'), { target: { value: '  묶음을 작게  ' } });

  vi.mocked(applyAlertSettingDraft).mockRejectedValueOnce(problem(409, 'INVALID_TRANSITION', '초안이 바뀌었습니다. 다시 확인하세요.'));
  fireEvent.submit(dialog.getByRole('button', { name: '적용 확인' }).closest('form'));
  expect(await dialog.findByRole('alert')).toHaveTextContent('초안이 바뀌었습니다. 다시 확인하세요.');

  const applied = { ...base, canApply: true, draft: null,
    active: row(draft, { status: 'ACTIVE', appliedBy: '관리자 A', appliedAt: '2023-09-18T02:00:00Z', comment: '묶음을 작게' }),
    history: [row(base.active, { status: 'RETIRED', retiredAt: '2023-09-18T02:00:00Z' })] };
  vi.mocked(applyAlertSettingDraft).mockResolvedValue(applied);
  await act(async () => { fireEvent.submit(dialog.getByRole('button', { name: '적용 확인' }).closest('form')); });
  expect(applyAlertSettingDraft).toHaveBeenLastCalledWith({ policyVersion: 'alg-0123456789ab', comment: '묶음을 작게' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '설정 적용' })).not.toBeInTheDocument());
  expect(await screen.findByText(/설정을 적용했습니다/)).toBeInTheDocument();
  expect(part('적용 중인 설정').getByText('alg-0123456789ab')).toBeInTheDocument();
  expect(part('초안').getByText('저장된 초안이 없습니다.')).toBeInTheDocument();
  expect(within(screen.getByRole('table', { name: '지난 설정' })).getByText('block-pin-3')).toBeInTheDocument();
  // 적용된 뒤에는 돌려받은 설정을 쓴다. 앞서 거절당했다고 다시 읽지 않는다
  expect(fetchAlertSettings).toHaveBeenCalledTimes(1);
}));

it('초안 삭제는 확인을 거쳐 지우고 적용 중인 설정의 값으로 돌아간다', () => withDialog(async () => {
  const editor = await adminEditor({ draft: savedDraft() });
  expect(editor.getByLabelText(coreMaxLabel)).toHaveValue('32');
  fireEvent.click(button('초안 삭제'));
  const dialog = within(screen.getByRole('dialog', { name: '초안 삭제' }));
  expect(dialog.getByText(/적용 중인 설정과 지난 설정은 그대로 남습니다/)).toBeInTheDocument();

  vi.mocked(deleteAlertSettingDraft).mockResolvedValue(undefined);
  vi.mocked(fetchAlertSettings).mockResolvedValue({ ...base, canApply: true });
  await act(async () => { fireEvent.submit(dialog.getByRole('button', { name: '삭제' }).closest('form')); });
  expect(deleteAlertSettingDraft).toHaveBeenCalledTimes(1);
  expect(await screen.findByText('초안을 삭제했습니다.')).toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: '초안 삭제' })).not.toBeInTheDocument();
  expect(screen.getByLabelText(coreMaxLabel)).toHaveValue('64');
  expect(part('초안').getByText('저장된 초안이 없습니다.')).toBeInTheDocument();
}));
