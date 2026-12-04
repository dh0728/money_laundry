import { expect, test } from 'vitest';
import { applyCandidateCounts, caseCandidateCounts, caseCandidates } from './case-candidates';
import { sharedCaseEvidence } from './case-graph-scope';

const transfer = (code, from, to) => ({ code, from: { code: from }, to: { code: to } });
const cases = [
  { code: 'A-1', kind: 'Alert', related: [transfer('T-1', 'a', 'b'), transfer('T-2', 'b', 'c')] },
  { code: 'A-2', kind: 'Alert', related: [transfer('T-2', 'b', 'c'), transfer('T-3', 'c', 'd')] },
  { code: 'A-3', kind: 'Alert', related: [transfer('T-4', 'd', 'e')] },
  { code: 'A-4', kind: 'Alert', related: [transfer('T-5', 'x', 'y')] },
  { code: 'A-5', kind: 'Alert', related: [] },
  { code: 'E-1', kind: 'Episode', related: [transfer('T-1', 'a', 'b'), transfer('T-2', 'b', 'c'), transfer('T-3', 'c', 'd')] },
  { code: 'E-2', kind: 'Episode', related: [transfer('T-6', 'e', 'f')] },
];

// 관련 탭의 후보 목록(preview-case-graph.jsx 의 casesSharingEvidence)과 같은 규칙으로 하나씩 견준 건수.
const listed = active => cases.filter(record => {
  if (record.code === active.code || (active.kind === 'Episode' && record.kind !== 'Alert')) return false;
  const { transactions, accounts } = sharedCaseEvidence(active, record);
  return transactions.length > 0 || accounts.length > 0;
}).length;

test('연관 후보 수는 관련 탭의 후보 목록 건수와 같다', () => {
  const counts = caseCandidateCounts(cases);
  expect(Object.fromEntries(counts)).toEqual(Object.fromEntries(cases.map(row => [row.code, listed(row)])));
  expect(Object.fromEntries(cases.map(row => [row.code, caseCandidates(row, cases).length]))).toEqual(Object.fromEntries(counts));
  expect(caseCandidates(cases[2], cases).map(row => row.code)).toEqual(['A-2', 'E-1', 'E-2']);
  // 계좌 여러 개로 이어진 업무도 한 번만 세고, Episode의 후보에는 다른 Episode가 들어가지 않는다.
  expect(Object.fromEntries(counts)).toEqual({ 'A-1': 2, 'A-2': 3, 'A-3': 3, 'A-4': 0, 'A-5': 0, 'E-1': 3, 'E-2': 1 });
});

test('행에 건수를 적고, 받아 둔 건수가 있으면 다시 세지 않는다', () => {
  const rows = cases.map(row => ({ ...row }));
  const counts = applyCandidateCounts(rows);
  expect(rows.map(row => row.candidateCount)).toEqual([2, 3, 3, 0, 0, 3, 1]);
  const rebuilt = [{ code: 'A-1', kind: 'Alert', related: [] }, { code: 'A-9', kind: 'Alert', related: [] }];
  expect(applyCandidateCounts(rebuilt, counts)).toBe(counts);
  expect(rebuilt.map(row => row.candidateCount)).toEqual([2, 0]);
});
