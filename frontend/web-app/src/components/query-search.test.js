import { expect, it } from 'vitest';
import { matchesSearch, visibleCaseRows } from './query-controls';

const rows = [
  { code: 'A-230916-002188', pattern: 'Fan-in 100%', assigned: true, assigneeName: '오분석', assignee: 'reviewer',
    status: '처리 전', verdict: 'unjudged', date: new Date(2023, 8, 16) },
  { code: 'A-230915-000123', pattern: 'Cycle 74%', assigned: false, assigneeName: '김조사', assignee: 'kim',
    status: '처리 중', verdict: 'unjudged', date: new Date(2023, 8, 15) },
  { code: 'E-230914-000013', pattern: 'Fan-out 60%', patterns: ['Fan-out', 'Gather-scatter'], assigned: false, assignee: 'lee',
    status: '처리 중', verdict: 'unjudged', date: new Date(2023, 8, 14) },
];
const query = search => ({ sort: '', risks: [], patterns: [], elapsed: [], statuses: [], verdicts: [], assignment: 'all', range: undefined, search });
const codes = search => visibleCaseRows(rows, query(search)).map(row => row.code);

it('Alert·Episode 목록은 ID·탐지 유형·담당자로 찾는다', () => {
  expect(codes('')).toEqual(rows.map(row => row.code));
  expect(codes('002188')).toEqual(['A-230916-002188']);
  expect(codes('FAN')).toEqual(['A-230916-002188', 'E-230914-000013']);
  expect(codes('gather')).toEqual(['E-230914-000013']);
  expect(codes('김조사')).toEqual(['A-230915-000123']);
  expect(codes('lee')).toEqual(['E-230914-000013']);
  expect(codes('내 담당')).toEqual(['A-230916-002188']);
  expect(codes('zzz')).toEqual([]);
});

it('여러 낱말은 모두 들어 있어야 맞는다', () => {
  expect(codes('fan 오분석')).toEqual(['A-230916-002188']);
  expect(matchesSearch(['J-230908-000001', 'A-230916-002188', '오분석'], ' j-2309  오분석 ')).toBe(true);
  expect(matchesSearch(['J-230908-000001', '오분석'], 'j-2309 김조사')).toBe(false);
});

it('연관 후보 필터는 건수 구간으로 고르고, 연관 후보순은 건수로 정렬한다', () => {
  const counted = [0, 2, 3, 7].map((candidateCount, index) => ({ ...rows[0], code: `A-230916-00000${index}`, candidateCount }));
  const pick = (candidates, sort = '') => visibleCaseRows(counted, { ...query(''), candidates, sort }).map(row => row.candidateCount);
  expect(pick([])).toEqual([0, 2, 3, 7]);
  expect(pick(['none'])).toEqual([0]);
  expect(pick(['some'])).toEqual([3]);
  expect(pick(['few', 'many'])).toEqual([2, 7]);
  expect(pick([], 'candidates')).toEqual([7, 3, 2, 0]);
  expect(pick(['few', 'some'], 'candidates-asc')).toEqual([2, 3]);
});

it('씨앗 출처 필터는 룰 일치 · 모델 · 룰 단독으로 고르고, 검토 우선순은 위험 구간 → 씨앗 출처 → 점수로 정렬한다', () => {
  // 기본 위험 구간: 90점 이상 위험, 70점 이상 주의
  const sourced = [['a', 95, 'model'], ['b', 91, 'both'], ['c', 89, 'model'], ['d', 71, 'rule'], ['e', 72, 'both']]
    .map(([name, score, seedOrigin], index) => ({ ...rows[0], code: `A-230916-00000${index}`, name, score, seedOrigin }));
  const pick = (sources, sort = '') => visibleCaseRows(sourced, { ...query(''), sources, sort }).map(row => row.name);
  expect(pick([])).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect(pick(['both'])).toEqual(['b', 'e']);
  expect(pick(['rule', 'model'])).toEqual(['a', 'c', 'd']);
  // 같은 위험 구간에서는 점수가 낮아도 룰 일치가 먼저다
  expect(pick([], 'priority')).toEqual(['b', 'a', 'e', 'c', 'd']);
  expect(pick([], 'priority-asc')).toEqual(['d', 'c', 'e', 'a', 'b']);
  expect(pick(['model'], 'priority')).toEqual(['a', 'c']);
  // 씨앗 출처 조건이 없는 예전 조회 조건도 그대로 읽는다
  expect(visibleCaseRows(sourced, query('')).map(row => row.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
});
