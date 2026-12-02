import { beforeEach, expect, test, vi } from 'vitest';
import { loadLiveSource, resetLiveSource } from './live-data.js';

const served = vi.hoisted(() => ({ board: undefined }));
vi.mock('@/api/common', () => ({ getJson: vi.fn(async () => structuredClone(served.board)) }));
vi.mock('../auth/preview-session-user.js', () => ({ currentPreviewUser: () => ({ id: 1 }) }));

const summary = { riskScore: 0.5, primaryType: 'Fan-in', typeShare: 1, amountsByCurrency: {} };
const alert = (caseId, extra) => ({ caseId, kind: 'ALERT', status: 'OPEN', outcome: null, assigneeId: 1, createdAt: '2023-09-05T01:00:00Z',
  closedAt: null, ageDays: 3, reviewStartedAt: null, readAt: null, summary, members: [], ...extra });
const episode = (caseId, linkedAlertIds, extra) => ({ caseId, kind: 'EPISODE', status: 'OPEN', outcome: null, assigneeId: 1,
  createdAt: '2023-09-08T09:00:00Z', closedAt: null, ageDays: 0, summary, linkedAlertIds, members: [], ...extra });
const transferred = extra => alert(8, { status: 'CLOSED', outcome: 'TRANSFERRED', closedAt: '2023-09-08T09:00:00Z', episodeId: 13, ...extra });

const rows = async board => {
  served.board = { businessAt: '2023-09-08T09:00:00Z', nextEpisodeId: 30, transactions: [], ...board };
  return Object.fromEntries((await loadLiveSource()).cases.map(row => [row.caseId, row]));
};

beforeEach(() => resetLiveSource());

test('Episode가 열려 있으면 편입된 Alert는 처리 중·판정 전이다', async () => {
  const by = await rows({ cases: [episode(13, [8]), transferred()] });
  expect(by[13]).toMatchObject({ status: '처리 중', verdict: 'unjudged' });
  expect(by[8]).toMatchObject({ status: '처리 중', verdict: 'unjudged', open: false, episodeCode: 'E-230908-000013' });
  expect(by[8].closure).toBeUndefined();
}, 30_000);

test('Episode가 종결되면 편입된 Alert는 그 판정과 종결 시각을 따른다', async () => {
  const closed = outcome => episode(13, [8], { status: 'CLOSED', outcome, closedAt: '2023-09-09T01:00:00Z' });

  const suspicious = await rows({ cases: [closed('SUSPICIOUS'), transferred(), alert(6)] });
  expect(suspicious[13]).toMatchObject({ status: '처리 완료', verdict: 'abnormal' });
  expect(suspicious[8]).toMatchObject({ status: '처리 완료', verdict: 'abnormal', open: false, completedAt: '2023-09-09T01:00:00Z' });

  const normal = await rows({ cases: [closed('NORMAL'), transferred(), alert(6)] });
  expect(normal[8]).toMatchObject({ status: '처리 완료', verdict: 'normal' });
  // 편입되지 않은 열린 Alert는 그대로다.
  expect(normal[6]).toMatchObject({ status: '처리 전', verdict: 'unjudged' });
}, 30_000);

test('편입된 Alert의 소속 거래도 Episode가 열려 있는 동안은 처리 완료로 보이지 않는다', async () => {
  const tx = { txId: 7, occurredAt: '2023-09-04T15:20:00Z', fromAccountId: 'a', toAccountId: 'b', fromOwnerName: '가', toOwnerName: '나',
    amountPaid: 100, paymentCurrency: 'USD', paymentFormat: 'ACH', launderingScore: 0.91 };
  const members = [{ txId: 7, reviewRole: 'SUBJECT', state: 'PENDING', decision: null }];
  const by = await rows({ cases: [episode(13, [8], { members }), transferred({ members })], transactions: [tx] });
  expect(by[8].related[0]).toMatchObject({ status: '처리 중', verdict: 'unjudged' });
}, 30_000);

test('소속 Episode를 받지 못한 편입 Alert는 자기 값을 그대로 쓴다', async () => {
  const by = await rows({ cases: [transferred()] });
  expect(by[8]).toMatchObject({ status: '처리 완료', verdict: 'unjudged' });
}, 30_000);

test('조사 범위가 빠져 자동 종료된 Alert와 해체된 Episode는 판정 전이 아니라 종결 사유를 가진다', async () => {
  const closedAt = '2023-09-08T09:00:00Z';
  const by = await rows({ cases: [
    alert(20, { status: 'CLOSED', outcome: 'SCOPE_CLEARED', closedAt }),
    episode(21, [], { status: 'CLOSED', outcome: 'DISSOLVED', closedAt }),
    alert(5, { status: 'CLOSED', outcome: 'SUSPICIOUS', closedAt }),
  ] });
  expect(by[20]).toMatchObject({ status: '처리 완료', verdict: 'unjudged', closure: 'scopeCleared' });
  expect(by[21]).toMatchObject({ status: '처리 완료', verdict: 'unjudged', closure: 'dissolved' });
  expect(by[5]).toMatchObject({ status: '처리 완료', verdict: 'abnormal' });
  expect(by[5].closure).toBeUndefined();
}, 30_000);
