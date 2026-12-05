import { beforeEach, expect, test, vi } from 'vitest';

const board = {
  businessAt: '2023-09-08T09:00:00Z', nextEpisodeId: 21,
  cases: [
    { caseId: 13, kind: 'EPISODE', status: 'OPEN', outcome: null, assigneeId: 1, createdAt: '2023-09-08T09:00:00Z', closedAt: null, ageDays: 0,
      summary: { riskScore: 0.73, amountsByCurrency: { USD: 100 } },
      alertTypes: [{ alertId: 8, type: { code: 'FAN_OUT', probability: 0.6, status: 'JUDGED' } }, { alertId: 9, type: { code: 'FAN_IN', probability: 0.7, status: 'JUDGED' } }],
      linkedAlertIds: [8, 9], members: [{ txId: 7, reviewRole: 'SUBJECT', state: 'PENDING', decision: null }],
      links: [{ action: 'TRANSFER', alertIds: [8, 9], reason: '같은 자금 흐름', actor: '직원', at: '2023-09-08T09:00:00Z' },
        { action: 'UNLINK', alertIds: [99], reason: '무관', actor: '직원', at: '2023-09-08T10:00:00Z' }] },
    { caseId: 8, kind: 'ALERT', status: 'CLOSED', outcome: 'TRANSFERRED', assigneeId: 1, createdAt: '2023-09-07T01:00:00Z', closedAt: '2023-09-08T09:00:00Z', ageDays: 1,
      reviewStartedAt: null, readAt: null, episodeId: 13, summary: { riskScore: 0.5, amountsByCurrency: {} }, members: [],
      alertType: { code: 'FAN_OUT', probability: 0.6, probabilities: { FAN_OUT: 0.6, FAN_IN: 0.4, CYCLE: 0, SCATTER_GATHER: 0, GATHER_SCATTER: 0, RANDOM: 0 }, status: 'JUDGED' },
      edits: [{ action: 'MOVE', sourceAlertId: 8, targetAlertId: 6, txIds: [7], reason: '같은 흐름', editor: '직원', at: '2023-09-07T02:00:00Z' }] },
    { caseId: 5, kind: 'ALERT', status: 'CLOSED', outcome: 'SUSPICIOUS', assigneeId: 2, createdAt: '2023-09-05T16:30:00Z', closedAt: '2023-09-08T09:00:00Z', ageDays: 2,
      reviewStartedAt: '2023-09-06T00:00:00Z', summary: { riskScore: 0.9, amountsByCurrency: { USD: '100.00' }, seedSources: { both: 1, model: 2, rule: 0 } },
      alertType: { code: 'CYCLE', probability: 0.624, probabilities: { FAN_OUT: 0.2, FAN_IN: 0.176, CYCLE: 0.624, SCATTER_GATHER: 0, GATHER_SCATTER: 0, RANDOM: 0 }, status: 'RUNNING' },
      members: [{ txId: 7, reviewRole: 'SUBJECT', state: 'DECIDED', decision: 'SUSPICIOUS' }] },
    { caseId: 6, kind: 'ALERT', status: 'OPEN', outcome: null, assigneeId: 1, createdAt: '2023-09-05T01:00:00Z', closedAt: null, ageDays: 3,
      reviewStartedAt: null, readAt: null, summary: { riskScore: 0.4, amountsByCurrency: {}, seedSources: { both: 0, model: 0, rule: 2 } }, members: [] },
    { caseId: 9, kind: 'ALERT', status: 'OPEN', outcome: null, assigneeId: 1, createdAt: '2023-09-05T02:00:00Z', closedAt: null, ageDays: 3,
      reviewStartedAt: null, readAt: '2023-09-06T00:00:00Z', summary: { riskScore: 0.4, amountsByCurrency: {} }, members: [] },
  ],
  transactions: [{ txId: 7, occurredAt: '2023-09-04T15:20:00Z', fromAccountId: 'a', toAccountId: 'b', fromOwnerName: '가', toOwnerName: '나',
    fromOwnerType: 'Corporation', toOwnerType: null, amountPaid: 100, paymentCurrency: 'USD', paymentFormat: 'ACH', launderingScore: 0.91 }],
};

// 시험마다 서버 응답을 바꿀 수 있게 getJson 이 이 함수를 부른다.
let serverGet;

beforeEach(() => {
  vi.resetModules();
  serverGet = async () => board;
  vi.doMock('@/api/common', () => ({ getJson: vi.fn((...args) => serverGet(...args)) }));
  vi.doMock('../auth/preview-session-user.js', () => ({ currentPreviewUser: () => ({ id: 1 }) }));
});

test('server cases become screen rows with KST display codes and three-step status', async () => {
  const { loadLiveSource, liveCodes, liveNextEpisodeCode, serverIdFromCode } = await import('./live-data.js');
  const { cases, mine, transactions } = await loadLiveSource();
  const [episode, transferred, closed, open, read] = cases;

  expect(episode).toMatchObject({ code: 'E-230908-000013', kind: 'Episode', status: '처리 중', assigned: true, pattern: 'Fan-out · Fan-in', patterns: ['Fan-out', 'Fan-in'], score: 73, linkedAlerts: 1 });
  // 16:30Z is the next day in KST.
  expect(closed).toMatchObject({ code: 'A-230906-000005', status: '처리 완료', verdict: 'abnormal', open: false, pattern: 'Cycle 62%', amountByCurrency: { USD: 100 } });
  // Alert 유형은 가장 높은 유형과 그 확률이다. 재판정 중이면 그 상태를 함께 넘긴다. 판정 결과가 없는 Alert는 유형이 없다.
  expect(closed.alertType).toMatchObject({ code: 'CYCLE', status: 'RUNNING' });
  expect(open.pattern).toBeUndefined();
  expect(open).toMatchObject({ code: 'A-230905-000006', status: '처리 전', verdict: 'unjudged', unread: true, elapsed: 3 });
  expect(closed.related[0]).toMatchObject({ code: 'T-230905-00000007', timestamp: '2023-09-05 00:20', verdict: 'abnormal', score: 91,
    from: { owner: '가', code: 'a', ownerType: 'Corporation' }, to: { owner: '나', code: 'b', ownerType: null } });
  expect(episode.related[0].verdict).toBe('unjudged');
  expect(transactions).toHaveLength(1);
  // 열람 여부는 서버 값이다.
  expect(read).toMatchObject({ status: '처리 전', unread: false });
  // 씨앗 출처: 모델과 룰이 겹친 씨앗이 있으면 both, 룰만 고른 씨앗뿐이면 rule, 요약에 값이 없으면(예전 요약) model 이다.
  expect(closed).toMatchObject({ seedOrigin: 'both', seedSources: { both: 1, model: 2, rule: 0 } });
  expect(open.seedOrigin).toBe('rule');
  expect(read.seedOrigin).toBe('model');
  expect(read.seedSources).toBeUndefined();
  // Episode에 묶인 Alert는 처리 완료로 보이고 Episode ID를 가진다. Episode는 소속 Alert ID를 가진다.
  expect(transferred).toMatchObject({ status: '처리 완료', open: false, verdict: 'unjudged', episodeCode: 'E-230908-000013' });
  expect(episode.linkedAlertCodes).toEqual(['A-230907-000008', 'A-230905-000009']);
  // 묶고 푼 기록은 사유와 함께 오래된 것부터 온다. board에 없는 Alert는 코드 없이 건수로만 남는다. Alert에는 기록이 없다.
  expect(episode.linkHistory).toEqual([
    { action: 'link', alertCodes: ['A-230907-000008', 'A-230905-000009'], alertCount: 2, reason: '같은 자금 흐름', actor: '직원', at: '2023-09-08T09:00:00Z' },
    { action: 'unlink', alertCodes: [], alertCount: 1, reason: '무관', actor: '직원', at: '2023-09-08T10:00:00Z' },
  ]);
  expect(open.linkHistory).toBeUndefined();
  expect(transferred.membershipHistory).toEqual([{ action: 'move', sourceCode: 'A-230907-000008', targetCode: 'A-230905-000006',
    transactionCodes: ['T-230905-00000007'], reason: '같은 흐름', reviewer: '직원', at: '2023-09-07T02:00:00Z' }]);
  expect(liveNextEpisodeCode()).toBe('E-230908-000021');
  expect(mine.map(row => row.code)).toEqual(['E-230908-000013', 'A-230907-000008', 'A-230905-000006', 'A-230905-000009']);
  expect(liveCodes('A')).toEqual(['A-230907-000008', 'A-230906-000005', 'A-230905-000006', 'A-230905-000009']);
  expect(serverIdFromCode('A-230906-000005')).toBe(5);
  // The cold import pulls in query-controls.jsx (date picker, icons) and exceeds 5s on loaded CI runners.
}, 30_000);

test('바뀐 건만 받아 끼운 화면은 board 전체를 다시 받은 화면과 같다', async () => {
  // 서버에서 Alert 6 에 거래 7 이 옮겨 오고, Alert 9 는 다른 Alert 에 합쳐져 사라졌고, 새 거래 11 이 생겼다.
  const after = structuredClone(board);
  after.businessAt = '2023-09-08T09:05:00Z';
  Object.assign(after.cases.find(item => item.caseId === 6), {
    members: [{ txId: 7, reviewRole: 'SUBJECT', state: 'PENDING', decision: null }, { txId: 11, reviewRole: 'CONTEXT', state: 'PENDING', decision: null }],
    edits: [{ action: 'MOVE', sourceAlertId: 8, targetAlertId: 6, txIds: [7], reason: '같은 흐름', editor: '직원', at: '2023-09-08T09:04:00Z' }] });
  after.cases = after.cases.filter(item => item.caseId !== 9);
  after.cases.find(item => item.caseId === 13).linkedAlertIds = [8];
  after.transactions.push({ txId: 11, occurredAt: '2023-09-04T16:00:00Z', fromAccountId: 'c', toAccountId: 'd', fromOwnerName: '다', toOwnerName: '라',
    amountPaid: 5, paymentCurrency: 'USD', paymentFormat: 'ACH', launderingScore: 0.2 });
  const part = ids => ({ businessAt: after.businessAt,
    cases: after.cases.filter(item => ids.includes(item.caseId)),
    transactions: after.transactions.filter(row => after.cases.some(item => ids.includes(item.caseId)
      && (item.members.some(member => member.txId === row.txId) || (item.edits ?? []).some(edit => edit.txIds.includes(row.txId))))),
    missingIds: ids.filter(id => !after.cases.some(item => item.caseId === id)) });
  let changed = false;
  const getJson = vi.fn(async (path, params) => path === '/api/v1/review/board/cases'
    ? part(params.ids.split(',').map(Number)) : structuredClone(changed ? after : board));
  serverGet = getJson;
  const live = await import('./live-data.js');
  await live.loadLiveSource();
  changed = true;
  const merged = await live.refreshLiveCases([6, 9, undefined]);
  // Alert 9 는 Episode 13 에 묶여 있어 Episode 와 그 Alert(8)도 함께 받는다.
  expect(getJson).toHaveBeenLastCalledWith('/api/v1/review/board/cases', { ids: '6,8,9,13' });
  const full = await live.loadLiveSource();
  expect(merged).toEqual(full);
}, 30_000);

test('board 표식이 받아 둔 board 와 다를 때만 바뀐 것으로 본다', async () => {
  let version = 'v1';
  serverGet = async path => path === '/api/v1/review/board/version' ? { version } : { ...structuredClone(board), version: 'v1' };
  const { liveBoardChanged, loadLiveSource } = await import('./live-data.js');
  expect(await liveBoardChanged()).toBe(true); // 받아 둔 board 가 없다.
  await loadLiveSource();
  expect(await liveBoardChanged()).toBe(false);
  version = 'v2';
  expect(await liveBoardChanged()).toBe(true);
}, 30_000);

test('조사 시작·판정은 board 를 다시 받기 전에 먼저 보이고, 그 전에 출발한 board 가 늦게 와도 덮이지 않는다', async () => {
  const fresh = () => structuredClone(board);
  const confirmed = fresh();
  Object.assign(confirmed.cases.find(item => item.caseId === 6), {
    status: 'CLOSED', outcome: 'NORMAL', closedAt: '2023-09-08T10:00:00Z', reviewStartedAt: '2023-09-08T09:30:00Z' });
  const getJson = vi.fn().mockImplementationOnce(async () => fresh()).mockImplementationOnce(async () => fresh())
    .mockImplementation(async () => confirmed);
  serverGet = getJson;
  const { loadLiveSource, markLiveJudged, markLiveReviewStarted, rebuildLiveSource } = await import('./live-data.js');
  const row = () => rebuildLiveSource().cases.find(item => item.code === 'A-230905-000006');
  await loadLiveSource();
  expect(row()).toMatchObject({ status: '처리 전', unread: true });

  markLiveReviewStarted(6);
  expect(row()).toMatchObject({ status: '처리 중', unread: false });

  const judgment = { id: 'J-230908-000001', verdict: 'NORMAL', reasonCategory: 'OTHER', reason: '정상 거래', at: '2023-09-08T10:00:00Z', reviewer: '직원' };
  markLiveJudged({ kind: 'Alert', caseId: 6 }, judgment);
  expect(row()).toMatchObject({ status: '처리 완료', verdict: 'normal', open: false, judgment: { id: 'J-230908-000001', verdict: 'normal' } });

  // 판정 전에 출발한 board 가 늦게 와도 판정이 남는다
  await loadLiveSource();
  expect(row()).toMatchObject({ status: '처리 완료', verdict: 'normal' });
  // 서버에 반영된 board 가 오면 그 값을 쓴다
  await loadLiveSource();
  expect(row()).toMatchObject({ status: '처리 완료', verdict: 'normal', completedAt: '2023-09-08T10:00:00Z' });
}, 30_000);
