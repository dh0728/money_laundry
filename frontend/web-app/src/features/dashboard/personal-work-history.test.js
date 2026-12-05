import { expect, test } from 'vitest';
import { personalInvestigationFlow } from './dashboard-flows.js';
import { personalWorkHistory } from './personal-work-history.js';

test('the personal flow follows the lifecycle: waiting work stops at its step and started work passes on to the verdict', () => {
  const mine = [
    { code: 'alert-unread', kind: 'Alert', status: '처리 전', unread: true, elapsed: 5 },
    { code: 'alert-one', kind: 'Alert', status: '처리 전', elapsed: 1 },
    { code: 'alert-two', kind: 'Alert', status: '처리 완료', verdict: 'unjudged' },
    { code: 'episode-open', kind: 'Episode', status: '처리 중', elapsed: 4 },
    { code: 'episode', kind: 'Episode', status: '처리 완료', verdict: 'normal' },
  ];
  const { nodes, links } = personalInvestigationFlow(mine, {
    statusByCode: { 'alert-two': '처리 완료' }, verdictByCode: { 'alert-two': 'abnormal' },
  });
  expect(nodes.map(({ name, stage, count, detail, pass }) => [name, stage, count, detail, pass])).toEqual([
    ['Alert', 0, 3, undefined, undefined], ['Episode', 0, 2, undefined, undefined],
    ['미확인', 1, 1, '3일 초과 1건', undefined], ['착수 대기', 1, 1, undefined, undefined], ['착수', 1, 3, undefined, true],
    ['판정 대기', 2, 1, '3일 초과 1건', undefined], ['이상 판정', 2, 1, undefined, undefined], ['정상 종결', 2, 1, undefined, undefined],
  ]);
  expect(links.map(({ source, target, count }) => [nodes[source].name, nodes[target].name, count])).toEqual([
    ['Alert', '미확인', 1], ['Alert', '착수 대기', 1], ['Alert', '착수', 1], ['Episode', '착수', 2],
    ['착수', '판정 대기', 1], ['착수', '이상 판정', 1], ['착수', '정상 종결', 1],
  ]);
});

test('personal history shows applied transfers in both directions and keeps earlier judgments after reopening', () => {
  const previousJudgment = { id: 'old', at: '2026-11-24T15:00:00Z' };
  const currentJudgment = { id: 'new', at: '2026-11-25T12:00:00+09:00' };
  const requests = [
    { id: 'received', code: 'alert-one', before: { assignee: 'other' }, assignee: 'me', appliedAt: '2026-11-24T15:30:00Z' },
    { id: 'sent', code: 'alert-two', before: { assignee: 'me' }, assignee: 'other', appliedAt: '2026-11-25T10:00:00+09:00' },
    { id: 'unapplied', code: 'alert-two', before: { assignee: 'other' }, assignee: 'me' },
    { id: 'reopen', code: 'alert-one', before: { assignee: 'me', verdict: 'normal', judgment: previousJudgment } },
  ];
  const cases = [
    { code: 'alert-one', assignee: 'me', verdict: 'abnormal', judgment: currentJudgment },
    { code: 'alert-two', assignee: 'other', verdict: 'abnormal', judgment: { id: 'others', at: currentJudgment.at } },
  ];
  const day = new Date(2026, 10, 25);
  const { assignments, judgments } = personalWorkHistory(cases, requests, 'me', { from: day, to: day });
  expect(assignments.map(row => [row.id, row.incoming])).toEqual([['sent', false], ['received', true]]);
  expect(judgments.map(row => row.id)).toEqual(['new', 'old']);
});
