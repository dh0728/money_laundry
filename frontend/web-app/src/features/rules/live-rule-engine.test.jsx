import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/common';
import {
  cloneRule, commandRule, createRule, createRuleVersion, deleteRuleDraft, fetchRule, fetchRuleCatalog, fetchRules, saveRuleDraft, validateRule,
} from '@/api/rules';
import { LiveRuleBuilder } from './live-rule-builder';
import { LiveRuleList } from './live-rule-list';
import { openRuleInList } from './live-rule-store';
import { activeRuleFixture, catalogFixture, checkFixture, draftRuleFixture, rulesFixture } from './rule-test-fixtures';

// 서비스 모드의 룰 만들기 · 룰 목록. 서버 응답은 실제 응답을 줄인 것(rule-test-fixtures)으로 대신한다.
vi.mock('@/api/rules', () => ({
  fetchRuleCatalog: vi.fn(), fetchRules: vi.fn(), fetchRule: vi.fn(), validateRule: vi.fn(), createRule: vi.fn(), saveRuleDraft: vi.fn(), deleteRuleDraft: vi.fn(),
  commandRule: vi.fn(), createRuleVersion: vi.fn(), cloneRule: vi.fn(),
}));

// 룰 목록으로 넘어가는 것(페이지를 새로 읽는다)만 가짜로 바꾸고 나머지는 그대로 쓴다
vi.mock('./live-rule-store', async original => ({ ...(await original()), openRuleInList: vi.fn() }));

const fanOutDefaults = catalogFixture.templates.find(template => template.key === 'FAN_OUT').defaults;
const fanOut = { schema: 2, template: 'FAN_OUT', ...fanOutDefaults };
// 문장은 서버가 준 한 문장을 그대로 보여 주고, 조건 항목의 이름과 값만 굵게 한다
const fanOutSentence = checkFixture.sentence;
const summaryName = '이 룰을 문장으로 읽으면';
const summaryLines = () => part(summaryName).getAllByRole('paragraph');
const highlighted = line => Array.from(line.querySelectorAll('strong'), term => term.textContent);
const problem = (status, code, detail) => new ApiError({ type: 'about:blank', title: code, status, code, detail });

let footer;
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.mocked(fetchRuleCatalog).mockResolvedValue(catalogFixture);
  vi.mocked(fetchRules).mockResolvedValue(rulesFixture);
  vi.mocked(fetchRule).mockImplementation(ruleId => Promise.resolve(ruleId === 4 ? draftRuleFixture : activeRuleFixture));
  vi.mocked(validateRule).mockResolvedValue(checkFixture);
  vi.mocked(createRule).mockResolvedValue({ ruleId: 9, code: 'RULE-009', versionId: 31, revision: 0 });
  vi.mocked(saveRuleDraft).mockResolvedValue({ ...checkFixture, ruleId: 9, code: 'RULE-009', name: '분산 송금 감시', versionId: 31, versionNo: 1, status: 'DRAFT', revision: 1 });
  vi.mocked(deleteRuleDraft).mockResolvedValue(undefined);
  footer = document.createElement('footer');
  document.body.append(footer);
  window.history.replaceState(null, '', '/rules/new');
});
afterEach(() => {
  footer.remove();
  vi.clearAllMocks();
});

const builder = async props => {
  render(<LiveRuleBuilder actionsHost={footer} {...props} />);
  await screen.findByRole('group', { name: '조건 블록' }, { timeout: 3000 });
  // 조건을 고친 뒤 0.3초 모아서 검증한다
  await waitFor(() => expect(summaryLines()[0]).toHaveTextContent(fanOutSentence), { timeout: 3000 });
};
const saveButton = () => within(footer).getByRole('button', { name: '초안 저장' });
const lastChecked = () => vi.mocked(validateRule).mock.calls.at(-1)[0];
const part = name => within(screen.getByRole('region', { name }));
function sharedTableHeading(name, count) {
  const frame = screen.getByRole('table', { name }).closest('.data-table-frame');
  expect(frame).toBeInTheDocument();
  expect(frame.closest('.screen-panel, .panel-material, .panel-inset')).toBeNull();
  const heading = frame.querySelector(':scope > .data-table-heading');
  expect(within(heading).getByRole('heading', { name })).toBeInTheDocument();
  expect(heading.querySelector('.count-tag')).toHaveTextContent(count);
  return within(heading);
}
const chooseWindow = async option => {
  fireEvent.keyDown(part('기간').getByRole('combobox', { name: '기간' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};

it('첫 템플릿의 기본값을 IF → THEN 블록에 채우고 문장과 체크리스트를 보여 준다', async () => {
  await builder();
  expect(screen.getByRole('heading', { name: '새 룰' })).toBeInTheDocument();
  expect(lastChecked()).toEqual({ template: 'FAN_OUT', definition: fanOut });

  const block = within(screen.getByRole('group', { name: '조건 블록' }));
  expect(block.getByText('IF')).toBeInTheDocument();
  expect(block.getByText('THEN')).toBeInTheDocument();
  expect(block.queryByRole('heading', { name: /검사 조건|적중 후 동작/ })).not.toBeInTheDocument();
  // 줄 사이는 AND 로 잇는다
  expect(part('세는 거래').getByText('AND')).toHaveAttribute('data-rule-match', 'ALL');
  expect(part('적중 조건').getByText('센 결과가 얼마면 적중인지 정합니다.')).toBeInTheDocument();
  expect(part('세는 거래').getByLabelText('건당 금액 값')).toHaveValue('1,000');
  expect(part('기간').getByRole('combobox', { name: '기간' })).toHaveTextContent('7일');
  expect(part('적중 조건').getByLabelText('서로 다른 수취 계좌 수 값')).toHaveValue('6');
  // 문장을 여러 줄로 쪼개지 않는다
  expect(summaryLines().map(line => line.textContent)).toEqual([fanOutSentence]);
  expect(summaryLines().map(highlighted)).toEqual([
    ['처음 거래하는 상대', '건당 금액', '1,000 USD 이상', '7일', '서로 다른 수취 계좌 수', '6개 이상'],
  ]);
  // 템플릿 설명은 대상 · 검사 시점 · 세는 방식뿐이다. 기본값을 고른 실험의 성능과 다른 제품의 시나리오 이름은 보여 주지 않는다.
  expect(screen.getByText('세는 방식').nextElementSibling).toHaveTextContent('한 송금 계좌가 기간 안에 보낸 거래를 셉니다. 같은 계좌에 여러 번 보내도 수취 계좌 수는 1개입니다.');
  expect(screen.queryByText(/기본값 성능|정밀도|재현율|HI-Medium/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Oracle/)).not.toBeInTheDocument();
  expect(screen.getByText('템플릿 4개에서 고르면 기본값이 채워집니다.')).toBeInTheDocument();
  // 기본은 근거로만 표시이고, Alert 생성은 템플릿이 허용하면 고를 수 있다
  expect(block.getByText('룰에 적중한 거래가 기존 Alert에 포함되면 그 Alert에 근거로 붙입니다.')).toBeInTheDocument();
  fireEvent.keyDown(block.getByRole('combobox', { name: '적중했을 때' }), { key: 'ArrowDown' });
  expect(await screen.findByRole('option', { name: 'Alert 생성' })).not.toHaveAttribute('aria-disabled', 'true');
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });

  const checklist = within(screen.getByRole('region', { name: '검토 체크리스트' }));
  expect(checklist.getAllByRole('listitem').slice(0, 4).map(item => item.querySelector('strong').textContent)).toEqual(['형식', '조건', '데이터', '실행 비용']);
  expect(checklist.getByText(checkFixture.warnings[0])).toBeInTheDocument();
  // 이름이 없으면 저장하지 못한다
  expect(saveButton()).toBeDisabled();
});

it.each([
  ['단건 고액거래', '처음 거래하는 상대이고 건당 금액이 10,000 USD 이상인 거래가 들어오면 Alert에 근거로 표시합니다.',
    ['처음 거래하는 상대', '건당 금액', '10,000 USD 이상']],
  ['RANDOM', '건당 금액이 1,000 USD 이상이고 (처음 거래하는 상대 또는 환전 직후 송금)인 거래만 세어, 3일 안에 금액 비 0.8 ~ 1.25로 이어진 거래가 3건 이상(12건까지 따라감)이면 Alert에 근거로 표시합니다.',
    ['건당 금액', '1,000 USD 이상', '처음 거래하는 상대', '환전 직후 송금', '3일', '금액 비', '0.8 ~ 1.25', '3건 이상', '12건까지']],
  // 서버가 문장의 꼴을 바꿔도 그대로 보여 주고, 굵게 하는 것은 문장의 꼴에 기대지 않는다
  ['FAN-OUT', '새 문장 형식에서 건당 금액 1,000 USD 이상으로 표시됩니다.', ['건당 금액', '1,000 USD 이상']],
])('%s 문장을 서버가 준 한 문장 그대로 보여 주고 조건의 이름과 값만 굵게 한다', async (templateName, sentence, emphasis) => {
  await builder();
  vi.mocked(validateRule).mockResolvedValue({ ...checkFixture, sentence });
  if (templateName === 'FAN-OUT') {
    fireEvent.change(part('적중 조건').getByLabelText('서로 다른 수취 계좌 수 값'), { target: { value: '8' } });
  } else {
    fireEvent.click(part('템플릿 고르기').getByRole('button', { name: new RegExp(templateName) }));
  }
  await waitFor(() => expect(summaryLines().map(line => line.textContent)).toEqual([sentence]), { timeout: 3000 });
  expect(highlighted(summaryLines()[0])).toEqual(emphasis);
});

it('Alert 생성을 고르면 씨앗으로 쓴다는 설명을 보이고, 허용하지 않는 템플릿에서는 고르지 못한다', async () => {
  await builder();
  const block = () => within(screen.getByRole('group', { name: '조건 블록' }));
  fireEvent.keyDown(block().getByRole('combobox', { name: '적중했을 때' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: 'Alert 생성' }));
  expect(await block().findByText(/Alert 생성의 씨앗으로 씁니다/)).toBeInTheDocument();
  await waitFor(() => expect(lastChecked().definition.then).toBe('CREATE_ALERT'), { timeout: 3000 });

  // 단건 고액거래는 Alert 생성을 허용하지 않는다(카탈로그의 alert.allowed 가 false). 서버 검증과 같은 규칙이다.
  fireEvent.click(part('템플릿 고르기').getByRole('button', { name: /단건 고액거래/ }));
  await waitFor(() => expect(lastChecked()).toMatchObject({ template: 'LARGE_TX', definition: { then: 'ATTACH_EVIDENCE' } }), { timeout: 3000 });
  fireEvent.keyDown(block().getByRole('combobox', { name: '적중했을 때' }), { key: 'ArrowDown' });
  expect(await screen.findByRole('option', { name: 'Alert 생성 (이 템플릿은 고를 수 없음)' })).toHaveAttribute('aria-disabled', 'true');
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
});

it('목록과 상세는 THEN 이 Alert 생성인 룰 · 버전에 표시를 붙인다', async () => {
  const seeding = structuredClone(draftRuleFixture);
  seeding.working.definition.then = 'CREATE_ALERT';
  vi.mocked(fetchRules).mockResolvedValue({ ...rulesFixture,
    content: rulesFixture.content.map(rule => (rule.ruleId === 4 ? { ...rule, then: 'CREATE_ALERT' } : rule)) });
  vi.mocked(fetchRule).mockImplementation(ruleId => Promise.resolve(ruleId === 4 ? seeding : activeRuleFixture));
  render(<LiveRuleList initialRule="RULE-004" actionsHost={footer} />);
  await waitFor(() => expect(part('룰 상세').getByText('Alert 생성')).toBeInTheDocument());
  expect(within(screen.getByRole('button', { name: /RULE-004/ }).closest('tr')).getByText('Alert 생성')).toBeInTheDocument();
  // 근거로만 표시(기본)인 룰에는 붙이지 않는다
  expect(within(screen.getByRole('button', { name: /RULE-002/ }).closest('tr')).queryByText('Alert 생성')).not.toBeInTheDocument();
});

it('템플릿 목록 아래의 카드로 Alert 생성 설정에 가고, 고친 내용이 있으면 나가기 전에 묻는다', () => withDialog(async () => {
  await builder();
  const section = within(part('템플릿 고르기').getByRole('region', { name: 'Alert 생성' }));
  // 서버 없이 실행하면 설정은 샘플(기본 설정)이다. 적용 중인 묶는 방식을 카드에 적는다
  const card = await section.findByRole('button', { name: /Alert 생성 설정.*적용 중 · Alert 생성 알고리즘/ }, { timeout: 3000 });
  fireEvent.click(card);
  expect(window.location.pathname).toBe('/rules/alert-settings');

  // 고친 내용이 있으면 묻고, 나가기를 눌러야 간다
  window.history.replaceState(null, '', '/rules/new');
  fireEvent.change(screen.getByLabelText('룰 이름'), { target: { value: '분산 송금 감시' } });
  fireEvent.click(card);
  expect(window.location.pathname).toBe('/rules/new');
  const dialog = within(screen.getByRole('dialog', { name: '작성 취소' }));
  fireEvent.click(dialog.getByRole('button', { name: '나가기' }));
  expect(window.location.pathname).toBe('/rules/alert-settings');
}));

it('이후 제공 템플릿은 고를 수 없고, 다른 템플릿을 눌렀다 돌아와도 고치던 값이 남는다', async () => {
  await builder();
  const library = within(screen.getByRole('region', { name: '템플릿 고르기' }));
  expect(within(library.getByRole('region', { name: '이후 제공' })).getByRole('button')).toBeDisabled();

  fireEvent.change(part('적중 조건').getByLabelText('서로 다른 수취 계좌 수 값'), { target: { value: '9' } });
  fireEvent.click(library.getByRole('button', { name: /RANDOM/ }));
  // 경로형은 길 찾는 값 세 줄이 잠긴 줄로 나온다
  expect(part('적중 조건').getByLabelText('경로 거래 수')).toHaveValue('3');
  const alternatives = within(part('세는 거래').getByRole('group', { name: 'OR 그룹' }));
  expect(alternatives.getByText('OR')).toHaveAttribute('data-rule-match', 'ANY');
  expect(alternatives.getByRole('button', { name: '조건 추가' })).toHaveAttribute('data-rule-match', 'ANY');
  await waitFor(() => expect(lastChecked().template).toBe('RANDOM'), { timeout: 3000 });

  fireEvent.click(library.getByRole('button', { name: /FAN-OUT/ }));
  expect(part('적중 조건').getByLabelText('서로 다른 수취 계좌 수 값')).toHaveValue('9');
});

it('세는 거래의 OR 그룹은 하나만 추가할 수 있고 지우면 다시 열리며, 적중 조건의 그룹은 계속 추가할 수 있다', async () => {
  await builder();
  const filter = part('세는 거래');
  const addGroup = filter.getByRole('button', { name: 'OR 그룹 추가' });
  expect(addGroup).toBeEnabled();
  fireEvent.click(addGroup);
  expect(addGroup).toBeDisabled();
  expect(addGroup).toHaveAccessibleDescription('세는 거래에는 OR 그룹을 하나만 둘 수 있습니다.');
  expect(part('적중 조건').getByRole('button', { name: '그룹 추가' })).toBeEnabled();
  const group = within(filter.getByRole('group', { name: 'OR 그룹' }));
  fireEvent.click(group.getByRole('button', { name: 'OR 그룹 지우기' }));
  expect(addGroup).toBeEnabled();
  expect(addGroup).not.toHaveAttribute('title');
});

it('적중 조건의 AND 를 누르면 OR 로 바뀌고 새 그룹의 방식과 검증할 정의가 함께 바뀐다', async () => {
  await builder();
  const where = part('적중 조건');
  fireEvent.change(where.getByLabelText('서로 다른 수취 계좌 수 값'), { target: { value: '8' } });
  // 새 그룹은 바깥과 반대 방식으로 생긴다(바깥이 AND 면 안쪽은 OR). 버튼의 색이 그 방식을 따른다
  expect(where.getByRole('button', { name: '그룹 추가' })).toHaveAttribute('data-rule-match', 'ANY');
  const addTogether = where.getByRole('button', { name: '조건 추가' });
  expect(addTogether).toHaveAttribute('data-rule-match', 'ALL');
  fireEvent.click(addTogether);
  const topRow = where.getAllByLabelText('서로 다른 수취 계좌 수 값')[1].closest('li');
  expect(topRow).toHaveAttribute('data-rule-match', 'ALL');
  const connector = where.getByRole('button', { name: 'AND. 누르면 OR 로 바꿉니다' });
  expect(connector).toHaveTextContent('AND');
  expect(connector).toHaveAttribute('title', '눌러서 AND ↔ OR 바꾸기');
  expect(connector).toHaveAttribute('data-rule-match', 'ALL');
  fireEvent.click(connector);
  expect(topRow).toHaveAttribute('data-rule-match', 'ANY');
  expect(where.getByRole('button', { name: 'OR. 누르면 AND 로 바꿉니다' })).toHaveAttribute('data-rule-match', 'ANY');
  expect(where.getByRole('button', { name: '조건 추가' })).toHaveAttribute('data-rule-match', 'ANY');

  await waitFor(() => expect(lastChecked().definition.where).toEqual({
    op: 'ANY', items: [{ metric: 'DISTINCT_COUNTERPARTIES', cmp: 'GTE', value: 8 }, { metric: 'DISTINCT_COUNTERPARTIES', cmp: 'GTE' }],
  }), { timeout: 3000 });
  const addRequiredGroup = where.getByRole('button', { name: '그룹 추가' });
  expect(addRequiredGroup).toHaveAttribute('data-rule-match', 'ALL');
  fireEvent.click(addRequiredGroup);
  const requiredGroup = where.getByRole('group', { name: '안쪽 그룹' });
  expect(requiredGroup).toHaveAttribute('data-rule-match', 'ALL');
  const required = within(requiredGroup);
  fireEvent.click(required.getByRole('button', { name: '조건 추가' }));
  expect(required.getAllByLabelText('서로 다른 수취 계좌 수 값')[1].closest('li')).toHaveAttribute('data-rule-match', 'ALL');
  expect(required.getByRole('button', { name: 'AND. 누르면 OR 로 바꿉니다' })).toHaveAttribute('data-rule-match', 'ALL');
  await waitFor(() => expect(lastChecked().definition.where.items[2]).toEqual({
    op: 'ALL', items: [{ metric: 'DISTINCT_COUNTERPARTIES', cmp: 'GTE' }, { metric: 'DISTINCT_COUNTERPARTIES', cmp: 'GTE' }],
  }), { timeout: 3000 });
  // 원래 기본값은 그대로다
  expect(fanOutDefaults.where.items).toEqual([{ metric: 'DISTINCT_COUNTERPARTIES', cmp: 'GTE', value: 6 }]);
});

it('새 룰을 저장하면 룰을 만들고 룰 목록으로 가서 그 룰을 보여 준다', async () => {
  await builder();
  fireEvent.change(screen.getByLabelText('룰 이름'), { target: { value: '  분산 송금 감시  ' } });
  await waitFor(() => expect(saveButton()).toBeEnabled());
  fireEvent.click(saveButton());

  await waitFor(() => expect(openRuleInList).toHaveBeenCalledWith('RULE-009'));
  expect(createRule).toHaveBeenCalledWith({ name: '분산 송금 감시', template: 'FAN_OUT', definition: fanOut });
  expect(openRuleInList).toHaveBeenCalledTimes(1);
  // 화면이 넘어갈 때까지 저장 버튼은 꺼져 있다. 한 번 더 눌러도 룰이 또 생기지 않는다.
  expect(saveButton()).toBeDisabled();
  fireEvent.click(saveButton());
  expect(createRule).toHaveBeenCalledTimes(1);
  // 예전에는 이 화면에 머물며 "초안이 저장되었습니다"와 링크를 보여 줬다
  expect(screen.queryByText(/초안이 저장되었습니다/)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '저장한 룰 보기' })).not.toBeInTheDocument();
});

it('이어서 쓰던 초안을 저장하면 같은 초안을 revision 과 함께 고치고 룰 목록으로 간다', async () => {
  render(<LiveRuleBuilder actionsHost={footer} initialRuleId={4} />);
  expect(await screen.findByRole('heading', { name: 'RULE-004 · v1 작성 중' })).toBeInTheDocument();
  await waitFor(() => expect(summaryLines()[0]).toHaveTextContent(fanOutSentence), { timeout: 3000 });
  // 고친 것이 없으면 저장하지 않고, 저장된 룰의 템플릿은 바꾸지 못한다
  expect(saveButton()).toBeDisabled();
  expect(screen.getByRole('button', { name: /RANDOM/ })).toBeDisabled();

  await chooseWindow('24시간');
  await waitFor(() => expect(lastChecked()).toMatchObject({ ruleId: 4, definition: { windowMinutes: 1440 } }), { timeout: 3000 });
  await waitFor(() => expect(saveButton()).toBeEnabled());
  fireEvent.click(saveButton());
  await waitFor(() => expect(openRuleInList).toHaveBeenCalledWith('RULE-004'));
  expect(saveRuleDraft).toHaveBeenCalledWith(4, draftRuleFixture.working.versionId,
    { name: '분산 송금 감시', definition: { ...draftRuleFixture.working.definition, windowMinutes: 1440 }, revision: draftRuleFixture.working.revision });
  expect(createRule).not.toHaveBeenCalled();
});

it('고친 조건을 확인하지 못하면 고치기 전 조건의 문장을 남기지 않고 저장을 막는다', async () => {
  await builder();
  fireEvent.change(screen.getByLabelText('룰 이름'), { target: { value: '분산 송금 감시' } });
  await waitFor(() => expect(saveButton()).toBeEnabled(), { timeout: 3000 });

  // 샘플 모드에서 떠 두지 않은 조건으로 고쳤을 때도 이 길이다
  vi.mocked(validateRule).mockRejectedValue(problem(422, 'SAMPLE_CHECK_UNAVAILABLE', '고친 조건은 서버에 연결해야 검사합니다.'));
  fireEvent.change(part('적중 조건').getByLabelText('서로 다른 수취 계좌 수 값'), { target: { value: '5' } });
  expect(await part('이 룰을 문장으로 읽으면').findByText('고친 조건은 서버에 연결해야 검사합니다.', undefined, { timeout: 3000 })).toBeInTheDocument();
  expect(summaryLines()).toHaveLength(1);
  expect(highlighted(summaryLines()[0])).toEqual([]);
  expect(part('검토 체크리스트').getByRole('alert')).toHaveTextContent('고친 조건은 서버에 연결해야 검사합니다.');
  expect(part('검토 체크리스트').queryByText('네 항목을 모두 통과했습니다.')).not.toBeInTheDocument();
  expect(saveButton()).toBeDisabled();

  // 되돌리면 다시 검사한다
  vi.mocked(validateRule).mockResolvedValue(checkFixture);
  fireEvent.change(part('적중 조건').getByLabelText('서로 다른 수취 계좌 수 값'), { target: { value: '6' } });
  await waitFor(() => expect(summaryLines()[0]).toHaveTextContent(fanOutSentence), { timeout: 3000 });
  await waitFor(() => expect(saveButton()).toBeEnabled());
});

it('형식이 틀리면 저장을 막고, 서버가 저장을 거절하면 사유를 보여 준다', async () => {
  vi.mocked(validateRule).mockResolvedValue({ ...checkFixture, canSave: false, canRun: false, sentence: null, summary: null,
    items: checkFixture.items.map(item => (item.key === 'FORMAT' ? { ...item, ok: false, errors: ['적중 조건이 1개 이상 있어야 합니다.'] } : item)) });
  render(<LiveRuleBuilder actionsHost={footer} />);
  expect(await screen.findByText('적중 조건이 1개 이상 있어야 합니다.', undefined, { timeout: 3000 })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('룰 이름'), { target: { value: '분산 송금 감시' } });
  expect(screen.getByText('형식이 맞지 않아 문장으로 읽을 수 없습니다.')).toBeInTheDocument();
  expect(saveButton()).toBeDisabled();

  vi.mocked(validateRule).mockResolvedValue(checkFixture);
  vi.mocked(createRule).mockRejectedValue(problem(403, 'FORBIDDEN_ROLE', '룰을 만들 권한이 없습니다.'));
  await chooseWindow('24시간');
  await waitFor(() => expect(saveButton()).toBeEnabled(), { timeout: 3000 });
  fireEvent.click(saveButton());
  expect(await screen.findByRole('alert')).toHaveTextContent('룰을 만들 권한이 없습니다.');
  // 저장하지 못하면 이 화면에 남아 사유를 보여 주고, 고쳐서 다시 저장할 수 있다
  expect(screen.getByRole('heading', { name: '새 룰' })).toBeInTheDocument();
  expect(openRuleInList).not.toHaveBeenCalled();
  expect(saveButton()).toBeEnabled();
});

it('이어서 작성은 저장된 초안을 불러오고, 고칠 수 없는 룰이면 새 룰로 연다', async () => {
  const { unmount } = render(<LiveRuleBuilder actionsHost={footer} initialRuleId={4} />);
  expect(await screen.findByRole('heading', { name: 'RULE-004 · v1 작성 중' })).toBeInTheDocument();
  expect(screen.getByLabelText('룰 이름')).toHaveValue('분산 송금 감시');
  await waitFor(() => expect(lastChecked()).toEqual({ template: 'FAN_OUT', definition: draftRuleFixture.working.definition, ruleId: 4 }), { timeout: 3000 });
  unmount();

  render(<LiveRuleBuilder actionsHost={footer} initialRuleId={2} />);
  expect(await screen.findByRole('heading', { name: '새 룰' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('RULE-002 에는 내가 고칠 수 있는 작성 중 버전이 없습니다.');
});

it('목록은 상태별 수 · 템플릿 · 대상 · 조건을 보여 주고, 상세는 조건 요약과 변경 기록을 보여 준다', async () => {
  render(<LiveRuleList initialRule="RULE-004" actionsHost={footer} />);
  // 상세는 목록이 온 뒤에 따로 읽는다.
  await waitFor(() => expect(part('룰 상세').getByText(draftRuleFixture.working.summary)).toBeInTheDocument());
  expect(screen.getByRole('region', { name: '룰 상세' })).toHaveTextContent('작업 중 버전 · v1');
  expect(part('룰 상세').queryByText(draftRuleFixture.working.sentence)).not.toBeInTheDocument();
  expect(fetchRule).toHaveBeenCalledWith(4);

  expect(within(screen.getByLabelText('룰 상태별 수')).getByText('등록된 룰').nextElementSibling).toHaveTextContent('2');
  sharedTableHeading('룰 목록', '2개');
  const row = within(screen.getByRole('button', { name: /RULE-004/ }).closest('tr'));
  expect(row.getByText('FAN-OUT · 분산 송금')).toBeInTheDocument();
  expect(row.getByText('계좌')).toBeInTheDocument();
  expect(row.getByText(draftRuleFixture.working.summary)).toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: '룰 변경 기록' })).getByText('룰 생성 · v1')).toBeInTheDocument();

  // 작성 중인 초안: 이어서 작성, 초안 삭제, 백테스트로 열기가 열려 있다
  const actions = within(footer);
  expect(actions.getByRole('link', { name: '이어서 작성' })).toHaveAttribute('href', '/rules/new?rule=RULE-004');
  expect(actions.getByRole('button', { name: '초안 삭제' })).toBeEnabled();
  expect(actions.getByRole('link', { name: '백테스트로 열기' })).toHaveAttribute('href', '/rules/backtest?rule=RULE-004');
  // 상태 명령은 서버가 준 것만 나오고, 할 수 없는 것은 이유와 함께 꺼져 있다
  for (const name of ['시험 운영 시작', '승인 요청']) {
    expect(actions.getByRole('button', { name })).toBeDisabled();
    expect(actions.getByRole('button', { name })).toHaveAttribute('title', '지금 조건으로 끝낸 백테스트가 있어야 합니다.');
  }
  for (const name of ['승인', '반려', '중지', '재개', '새 버전 만들기']) expect(actions.queryByRole('button', { name })).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: '룰 상세' })).toHaveTextContent('백테스트를 아직 돌리지 않았습니다.');
  expect(screen.queryByRole('region', { name: '룰 일일 실행' })).not.toBeInTheDocument();

  // 운영 중 룰에는 고칠 초안이 없다. 상세에만 있는 날짜와 판정 비율, 일일 실행 기록을 보여 준다.
  fireEvent.click(screen.getByRole('button', { name: /RULE-002/ }));
  await waitFor(() => expect(part('룰 상세').getByText(activeRuleFixture.operating.summary)).toBeInTheDocument());
  const detail = screen.getByRole('region', { name: '룰 상세' });
  expect(detail).toHaveTextContent('운영 버전 · v1');
  expect(within(detail).getByText('마지막 적중일').nextElementSibling).toHaveTextContent('2023-09-15');
  expect(within(detail).getByText('연결 Alert 정상 판정 비율').nextElementSibling).toHaveTextContent('50%');
  for (const duplicate of ['운영 적중', '연결 Alert', '대상 · 계좌', activeRuleFixture.templateName]) {
    expect(within(detail).queryByText(duplicate)).not.toBeInTheDocument();
  }
  expect(await sharedTableHeading('일일 실행', '2건').findByRole('button', { name: '다운로드' })).toBeInTheDocument();
  const executions = within(screen.getByRole('table', { name: '일일 실행' }));
  const runs = executions.getAllByRole('row');
  expect(runs[1]).toHaveTextContent('2023-09-16v1운영실패 · 쿼리 120초 초과');
  expect(runs[2]).toHaveTextContent('2023-09-15v1운영완료1,20430');
  expect(within(runs[2]).getByText('1,204')).toHaveAttribute('data-numeric', 'true');
  fireEvent.click(executions.getByRole('button', { name: '분석 날짜 · 오름차순 정렬' }));
  expect(executions.getAllByRole('row')[1]).toHaveTextContent('2023-09-15');
  expect(actions.getByRole('button', { name: '이어서 작성' })).toBeDisabled();
  expect(actions.getByRole('button', { name: '초안 삭제' })).toBeDisabled();
  expect(actions.getByRole('button', { name: '중지' })).toHaveAttribute('title', '관리자만 할 수 있습니다.');
  expect(actions.getByRole('button', { name: '새 버전 만들기' })).toBeEnabled();
});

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

it('상태 명령은 확인 창에서 사유를 받아 서버에 보내고, 바뀐 상세와 목록을 다시 보여 준다', () => withDialog(async () => {
  // 관리자가 본 승인 대기 룰: 승인 · 반려를 할 수 있고 둘 다 사유가 있어야 한다
  const pending = { ...draftRuleFixture, status: 'PENDING',
    working: { ...draftRuleFixture.working, status: 'PENDING', revision: 2, editable: false, deletable: false,
      backtest: { backtestId: 31, status: 'COMPLETED', currentDefinition: true, finishedAt: '2023-09-17T00:00:00Z' } },
    commands: [
      { action: 'WITHDRAW', versionId: 5, revision: 2, enabled: false, reason: '작성자만 할 수 있습니다.', commentRequired: false },
      { action: 'APPROVE', versionId: 5, revision: 2, enabled: true, reason: null, commentRequired: true },
      { action: 'REJECT', versionId: 5, revision: 2, enabled: true, reason: null, commentRequired: true },
    ] };
  const approved = { ...pending, status: 'ACTIVE', working: null, operating: { ...pending.working, status: 'ACTIVE', revision: 3 },
    commands: [{ action: 'PAUSE', versionId: 5, revision: 3, enabled: true, reason: null, commentRequired: true }],
    events: [{ at: '2023-09-17T00:00:00Z', actor: '관리자', action: 'APPROVED', comment: '백테스트 확인', versionNo: 1, selfApproved: true }] };
  vi.mocked(fetchRule).mockResolvedValue(pending);
  render(<LiveRuleList initialRule="RULE-004" actionsHost={footer} />);
  const actions = within(footer);
  await waitFor(() => expect(actions.getByRole('button', { name: '승인' })).toBeEnabled());
  expect(screen.getByRole('region', { name: '룰 상세' })).toHaveTextContent('지금 조건으로 백테스트를 끝냈습니다.');
  expect(actions.getByRole('button', { name: '되돌리기' })).toBeDisabled();
  // 버튼은 왼쪽부터 위험한 것, 가운데 보조, 오른쪽 끝에 주된 명령
  const order = ['반려', '되돌리기', '승인'].map(name => actions.getByRole('button', { name }));
  expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  fireEvent.click(actions.getByRole('button', { name: '승인' }));
  const dialog = within(screen.getByRole('dialog', { name: '룰 승인' }));
  expect(dialog.getByText('변경 후 상태 · 운영 중')).toBeInTheDocument();
  // 사유가 없으면 확인할 수 없다
  expect(dialog.getByRole('button', { name: '승인 확인' })).toBeDisabled();
  fireEvent.change(dialog.getByLabelText('사유'), { target: { value: '  백테스트 확인  ' } });

  vi.mocked(commandRule).mockRejectedValueOnce(problem(409, 'INVALID_TRANSITION', '다른 곳에서 먼저 바꿨습니다. 다시 조회하세요.'));
  fireEvent.submit(dialog.getByRole('button', { name: '승인 확인' }).closest('form'));
  expect(await dialog.findByRole('alert')).toHaveTextContent('다른 곳에서 먼저 바꿨습니다. 다시 조회하세요.');

  vi.mocked(commandRule).mockResolvedValue(approved);
  vi.mocked(fetchRule).mockResolvedValue(approved);
  vi.mocked(fetchRules).mockResolvedValue({ content: rulesFixture.content.map(rule => (rule.code === 'RULE-004' ? { ...rule, status: 'ACTIVE' } : rule)), counts: { ACTIVE: 2 } });
  await act(async () => { fireEvent.submit(dialog.getByRole('button', { name: '승인 확인' }).closest('form')); });
  // 다시 눌러도 같은 요청 번호라 서버는 한 번만 적용한다
  const [first, second] = vi.mocked(commandRule).mock.calls;
  expect(second).toEqual([4, { requestId: expect.any(String), action: 'APPROVE', versionId: 5, revision: 2, comment: '백테스트 확인' }]);
  expect(second[1].requestId).toBe(first[1].requestId);

  expect(screen.queryByRole('dialog', { name: '룰 승인' })).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('RULE-004 · 승인 · 운영 중');
  await waitFor(() => expect(actions.getByRole('button', { name: '중지' })).toBeEnabled());
  expect(actions.queryByRole('button', { name: '승인' })).not.toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: '룰 변경 기록' })).getByText('승인 · v1 · 본인 승인')).toBeInTheDocument();
  expect(within(screen.getByLabelText('룰 상태별 수')).getByText('운영 중').closest('div')).toHaveTextContent('2');
}));

it('새 버전 만들기는 운영 버전을 복사한 초안을 만들고 상세를 다시 읽는다', () => withDialog(async () => {
  render(<LiveRuleList initialRule="RULE-002" actionsHost={footer} />);
  const actions = within(footer);
  await waitFor(() => expect(actions.getByRole('button', { name: '새 버전 만들기' })).toBeEnabled());
  fireEvent.click(actions.getByRole('button', { name: '새 버전 만들기' }));
  const dialog = within(screen.getByRole('dialog', { name: '룰 새 버전 만들기' }));
  // 사유를 받지 않는다
  expect(dialog.queryByRole('textbox')).not.toBeInTheDocument();

  const drafted = { ...activeRuleFixture, working: { ...activeRuleFixture.operating, versionId: 9, versionNo: 2, status: 'DRAFT', editable: true, deletable: true, backtest: null },
    commands: [{ action: 'NEW_VERSION', versionId: 2, revision: 0, enabled: false, reason: '작업 중인 버전이 이미 있습니다.', commentRequired: false }] };
  vi.mocked(createRuleVersion).mockResolvedValue({ ruleId: 2, code: 'RULE-002', versionId: 9, versionNo: 2, revision: 0 });
  vi.mocked(fetchRule).mockResolvedValue(drafted);
  await act(async () => { fireEvent.submit(dialog.getByRole('button', { name: '새 버전 만들기 확인' }).closest('form')); });
  expect(createRuleVersion).toHaveBeenCalledWith(2);
  expect(commandRule).not.toHaveBeenCalled();
  await waitFor(() => expect(actions.getByRole('link', { name: '이어서 작성' })).toHaveAttribute('href', '/rules/new?rule=RULE-002'));
  expect(actions.getByRole('button', { name: '새 버전 만들기' })).toHaveAttribute('title', '작업 중인 버전이 이미 있습니다.');
  expect(screen.getByRole('region', { name: '룰 상세' })).toHaveTextContent('새 버전 · v2');
  expect(part('룰 상세').getByText('운영 버전과 같은 조건입니다.')).toBeInTheDocument();
  expect(part('룰 상세').getAllByText(activeRuleFixture.operating.summary)).toHaveLength(1);
}));

it('복제는 그 버전의 조건으로 새 룰을 만들고, 목록을 다시 읽어 새 룰을 고른다', () => withDialog(async () => {
  render(<LiveRuleList initialRule="RULE-002" actionsHost={footer} />);
  const actions = within(footer);
  await waitFor(() => expect(actions.getByRole('button', { name: '복제' })).toBeEnabled());
  fireEvent.click(actions.getByRole('button', { name: '복제' }));
  const dialog = within(screen.getByRole('dialog', { name: '룰 복제' }));
  // 어느 버전을 복제하는지 보여 주고, 사유는 받지 않는다
  expect(dialog.getByText('RULE-002').closest('p')).toHaveTextContent('RULE-002 · 운영 FAN-IN · v1');
  expect(dialog.getByText(/새 룰을 작성 중 상태로 만듭니다/)).toBeInTheDocument();
  expect(dialog.queryByRole('textbox')).not.toBeInTheDocument();

  // 서버는 새 룰(RULE-007)을 만든다. 담당자는 복제한 사람이고, 첫 기록에 어디서 복제했는지 남는다.
  const cloned = { ...draftRuleFixture, ruleId: 7, code: 'RULE-007', name: '운영 FAN-IN 복사본', template: 'FAN_IN', templateName: 'FAN-IN · 집중 수취',
    events: [{ at: '2023-09-17T00:00:00Z', actor: 'L1 심사자 A', action: 'CREATED', comment: '', versionNo: 1, clonedFrom: { code: 'RULE-002', versionNo: 1 } }] };
  vi.mocked(cloneRule).mockResolvedValue({ ruleId: 7, code: 'RULE-007', name: '운영 FAN-IN 복사본', versionId: 40, revision: 0 });
  vi.mocked(fetchRule).mockImplementation(ruleId => Promise.resolve(ruleId === 7 ? cloned : ruleId === 4 ? draftRuleFixture : activeRuleFixture));
  vi.mocked(fetchRules).mockResolvedValue({ ...rulesFixture, counts: { ...rulesFixture.counts, DRAFT: 2 },
    content: [...rulesFixture.content, { ...rulesFixture.content[1], ruleId: 7, code: 'RULE-007', name: '운영 FAN-IN 복사본', template: 'FAN_IN', templateName: 'FAN-IN · 집중 수취' }] });
  await act(async () => { fireEvent.submit(dialog.getByRole('button', { name: '복제 확인' }).closest('form')); });
  expect(cloneRule).toHaveBeenCalledWith(2, { versionId: 2 });
  expect(commandRule).not.toHaveBeenCalled();
  expect(createRuleVersion).not.toHaveBeenCalled();

  // 새 룰이 목록에 생기고 골라져 있다. 이어서 작성은 새 룰로 간다.
  await waitFor(() => expect(screen.getByRole('button', { name: /RULE-007/ })).toHaveAttribute('aria-pressed', 'true'));
  expect(screen.getByRole('region', { name: '룰 상세' })).toHaveTextContent('RULE-007');
  expect(actions.getByRole('link', { name: '이어서 작성' })).toHaveAttribute('href', '/rules/new?rule=RULE-007');
  expect(screen.getByRole('status')).toHaveTextContent('RULE-002 복제 · 새 룰 RULE-007');
  expect(within(screen.getByRole('region', { name: '룰 변경 기록' })).getByText(/RULE-002 v1 복제/)).toBeInTheDocument();
  // 원래 룰의 변경 기록에는 복제 표시가 없다
  fireEvent.click(screen.getByRole('button', { name: /RULE-002/ }));
  await waitFor(() => expect(screen.getByRole('region', { name: '룰 상세' })).toHaveTextContent('RULE-002'));
  expect(within(screen.getByRole('region', { name: '룰 변경 기록' })).queryByText(/복제/)).not.toBeInTheDocument();
}));

it('초안 삭제는 확인을 거쳐 지우고 목록을 다시 읽는다', async () => {
  const dialogApi = { showModal: HTMLDialogElement.prototype.showModal, close: HTMLDialogElement.prototype.close };
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  try {
    render(<LiveRuleList initialRule="RULE-004" actionsHost={footer} />);
    await waitFor(() => expect(within(footer).getByRole('button', { name: '초안 삭제' })).toBeEnabled());
    fireEvent.click(within(footer).getByRole('button', { name: '초안 삭제' }));
    const dialog = within(screen.getByRole('dialog', { name: '초안 삭제' }));
    expect(dialog.getByText('이 룰에는 다른 버전이 없어 룰과 변경 기록도 함께 삭제합니다.')).toBeInTheDocument();

    vi.mocked(deleteRuleDraft).mockRejectedValueOnce(problem(409, 'INVALID_TRANSITION', '시험 운영을 한 버전은 삭제할 수 없습니다.'));
    fireEvent.submit(dialog.getByRole('button', { name: '삭제' }).closest('form'));
    expect(await dialog.findByRole('alert')).toHaveTextContent('시험 운영을 한 버전은 삭제할 수 없습니다.');

    vi.mocked(fetchRules).mockResolvedValue({ content: rulesFixture.content.filter(rule => rule.code !== 'RULE-004'), counts: { ACTIVE: 1 } });
    await act(async () => { fireEvent.submit(dialog.getByRole('button', { name: '삭제' }).closest('form')); });
    expect(deleteRuleDraft).toHaveBeenLastCalledWith(4, draftRuleFixture.working.versionId);
    await waitFor(() => expect(screen.queryByRole('button', { name: /RULE-004/ })).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: '초안 삭제' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('RULE-004 v1 초안 삭제됨');
  } finally {
    Object.assign(HTMLDialogElement.prototype, dialogApi);
  }
});

it('목록을 못 읽으면 사유와 다시 시도를 보여 준다', async () => {
  vi.mocked(fetchRules).mockRejectedValueOnce(problem(500, 'INTERNAL', '룰 목록을 읽는 중 오류가 났습니다.'));
  render(<LiveRuleList actionsHost={footer} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('룰 목록을 읽는 중 오류가 났습니다.');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(await screen.findByRole('button', { name: /RULE-002/ })).toBeInTheDocument();
});
