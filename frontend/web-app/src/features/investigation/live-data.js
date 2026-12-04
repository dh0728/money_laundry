import { getJson } from '@/api/common';
import { dateFromCode } from '../../components/query-controls.jsx';
import { wasPreviewCaseRead } from './case-read-state.js';
import { currentPreviewUser } from '../auth/preview-session-user.js';
import { applyCandidateCounts } from './case-candidates.js';
import { seedOrigin } from './seed-origin.js';
import { alertTypePattern, episodeTypeNames } from './alert-type.js';

// 서버의 사건·거래를 화면이 읽는 행 모양으로 바꾼다. 화면 코드는 이 모양만 안다.
const kstParts = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const kstTimestamp = iso => kstParts.format(new Date(iso)).replace(',', '');
const stamp = iso => kstTimestamp(iso).slice(2, 10).replaceAll('-', '');
const verdicts = { NORMAL: 'normal', SUSPICIOUS: 'abnormal' };
// Episode의 Alert 연결 기록(board의 links)에서 서버 동작 이름을 화면 이름으로 바꾼다.
const linkActions = { TRANSFER: 'link', UNLINK: 'unlink', DISSOLVE: 'dissolve' };
const empty = { transactions: [], cases: [], mine: [], businessAt: undefined };
let board;
let source;
let loading;
let loadedAt;
// 연관 후보 수는 board 의 거래 구성으로만 정해진다. 읽음·착수처럼 브라우저 쪽 변화로 행을 다시 만들 때는 다시 세지 않는다.
let candidateCounts;
let countedBoard;
// 서버가 받아들인 조사 시작·판정을 board 를 다시 받기 전에 받아 둔 응답에 먼저 반영한다.
// 그 동작 전에 출발한 board 응답이 늦게 와도 덮이지 않게 두었다가, 서버 응답에 반영된 것이 보이면 지운다.
const startedLocally = new Map(); // Alert caseId → 착수 시각
const judgedLocally = new Map(); // 'ALERT:caseId' · 'EPISODE:caseId' → 판정 응답
const caseKey = (kind, caseId) => `${kind}:${caseId}`;

function applyLocalChanges() {
  for (const [caseId, at] of startedLocally) {
    const item = board?.cases.find(entry => entry.kind === 'ALERT' && entry.caseId === caseId);
    if (!item) continue;
    if (item.reviewStartedAt) startedLocally.delete(caseId);
    else {
      item.reviewStartedAt = at;
      item.readAt ??= at;
    }
  }
  for (const [key, judgment] of judgedLocally) {
    const item = board?.cases.find(entry => caseKey(entry.kind, entry.caseId) === key);
    if (!item) continue;
    if (item.status === 'CLOSED') judgedLocally.delete(key);
    else Object.assign(item, { status: 'CLOSED', outcome: judgment.verdict, closedAt: judgment.at, judgment });
  }
}

export function markLiveReviewStarted(caseId) {
  startedLocally.set(caseId, new Date().toISOString());
  applyLocalChanges();
}

/** judgment 는 서버의 판정 응답 그대로다(board 의 judgment 와 같은 모양). */
export function markLiveJudged(row, judgment) {
  judgedLocally.set(caseKey(row.kind === 'Episode' ? 'EPISODE' : 'ALERT', row.caseId), judgment);
  applyLocalChanges();
}

/** 사건마다 화면에 보이는 상태 값을 한 줄로 묶는다. 주기적으로 다시 받은 board 와 비교해 바뀐 건수를 센다. */
export function liveCaseSignatures() {
  return new Map((board?.cases ?? []).map(item => [caseKey(item.kind, item.caseId), [
    item.status, item.outcome, item.assigneeId, item.readAt, item.reviewStartedAt, item.closedAt, item.episodeId,
    item.dueOn, item.members?.length, item.edits?.length, item.judgment?.id,
    item.alertType?.code, item.alertType?.status,
  ].join('|')]));
}

export const caseCode = item =>
  `${item.kind === 'EPISODE' ? 'E' : 'A'}-${stamp(item.createdAt)}-${String(item.caseId).padStart(6, '0')}`;
export const transactionCode = row => `T-${stamp(row.occurredAt)}-${String(row.txId).padStart(8, '0')}`;
export const serverIdFromCode = code => Number(code.split('-')[2]);

function transactionRow(row) {
  const code = transactionCode(row);
  const timestamp = kstTimestamp(row.occurredAt);
  // ownerType: 소유주 유형(서버가 준 원래 단어, 없으면 null). 유형을 싣지 않는 옛 서버에서는 undefined라 태그를 그리지 않는다.
  const from = { owner: row.fromOwnerName, code: row.fromAccountId, ownerType: row.fromOwnerType };
  const to = { owner: row.toOwnerName, code: row.toAccountId, ownerType: row.toOwnerType };
  return {
    code, timestamp, amount: Number(row.amountPaid), currency: row.paymentCurrency, method: row.paymentFormat,
    incoming: false, verdict: 'unjudged', status: '처리 전', from, to,
    date: dateFromCode(code), hour: Number(timestamp.slice(11, 13)) - 9,
    score: Math.round((row.launderingScore ?? 0) * 100), suspicious: Boolean(row.suspicious),
    account: from.code, counterparty: to.code, owner: from.owner, serial: row.txId, txId: row.txId,
  };
}

function caseStatus(item) {
  if (item.status === 'CLOSED') return '처리 완료';
  // Episode는 직원이 Alert를 묶어 만든 사건이라 생성 시점부터 조사 중이다.
  return item.kind === 'EPISODE' || item.reviewStartedAt ? '처리 중' : '처리 전';
}

function caseRow(item, transactions, userId, codes) {
  const code = caseCode(item);
  const status = caseStatus(item);
  const transactionCodes = ids => ids.flatMap(id => transactions.get(id)?.code ?? []);
  const related = item.members.flatMap(member => {
    const record = transactions.get(member.txId);
    if (!record) return [];
    const verdict = verdicts[member.decision] ?? 'unjudged';
    return [{ ...record, verdict, status: member.state === 'PENDING' ? status : '처리 완료', reviewRole: member.reviewRole }];
  });
  const createdAt = item.createdAt;
  // Alert 는 자기 유형, Episode 는 묶인 Alert 들의 유형을 보인다.
  const patterns = item.kind === 'EPISODE' ? episodeTypeNames(item.alertTypes) : undefined;
  const assigned = item.assigneeId === userId;
  return {
    code, kind: item.kind === 'EPISODE' ? 'Episode' : 'Alert',
    verdict: verdicts[item.outcome] ?? 'unjudged', status, assigned, open: item.status === 'OPEN',
    // 열람 여부는 서버가 기억한다. 방금 연 사건은 다시 받아 오기 전에도 읽은 것으로 보인다.
    unread: assigned && status === '처리 전' && !item.readAt && !wasPreviewCaseRead(code),
    date: dateFromCode(code), createdAt, assignedAt: item.assignedAt, completedAt: item.closedAt ?? undefined,
    reviewStartedAt: item.reviewStartedAt ?? undefined,
    hour: Number(kstTimestamp(createdAt).slice(11, 13)) - 9, elapsed: item.ageDays,
    score: Math.round((item.summary.riskScore ?? 0) * 100),
    // 씨앗을 누가 골랐는가. 배지(룰 일치 · 룰 단독)와 검토 우선순 · 씨앗 출처 필터가 쓴다.
    seedSources: item.summary.seedSources, seedOrigin: seedOrigin(item.summary.seedSources),
    pattern: item.kind === 'EPISODE' ? patterns.join(' · ') || undefined : alertTypePattern(item.alertType),
    ...(patterns && { patterns }),
    ...(item.kind === 'ALERT' && item.alertType && { alertType: item.alertType }),
    related,
    relatedAccounts: new Set(related.flatMap(record => [record.account, record.counterparty])).size,
    amountByCurrency: Object.fromEntries(Object.entries(item.summary.amountsByCurrency ?? {})
      .map(([currency, amount]) => [currency, Number(amount)])),
    caseId: item.caseId, assigneeId: item.assigneeId, assigneeName: item.assigneeName,
    assignee: item.assigneeUsername, reviewDueOn: item.dueOn ?? undefined,
    ...(item.episodeId && { episodeCode: codes.get(item.episodeId) }),
    ...(item.kind === 'EPISODE' && { linkedAlertCodes: item.linkedAlertIds.map(id => codes.get(id)), linkedAlertCodesComplete: true }),
    // Episode를 묶고 풀 때 적은 사유. links를 주지 않는 예전 서버와도 맞게 없으면 빈 목록으로 둔다.
    ...(item.kind === 'EPISODE' && { linkHistory: (item.links ?? []).map(link => ({
      action: linkActions[link.action] ?? 'link', alertCodes: (link.alertIds ?? []).flatMap(id => codes.get(id) ?? []),
      alertCount: link.alertIds?.length ?? 0, reason: link.reason, actor: link.actor, at: link.at,
    })) }),
    ...(item.edits?.length && { membershipHistory: item.edits.map(edit => ({
      action: edit.action === 'MOVE' ? 'move' : 'remove', sourceCode: codes.get(edit.sourceAlertId),
      targetCode: edit.targetAlertId ? codes.get(edit.targetAlertId) : null,
      transactionCodes: transactionCodes(edit.txIds), reason: edit.reason, reviewer: edit.editor, at: edit.at,
    })) }),
    ...(item.judgment && { judgment: { ...item.judgment, code, verdict: verdicts[item.judgment.verdict] } }),
  };
}

function build() {
  const userId = currentPreviewUser()?.id;
  const transactions = new Map(board.transactions.map(row => [row.txId, transactionRow(row)]));
  const codes = new Map(board.cases.map(item => [item.caseId, caseCode(item)]));
  const cases = board.cases.map(item => caseRow(item, transactions, userId, codes));
  for (const row of cases) for (const record of row.related) {
    const shared = transactions.get(record.txId);
    if (record.verdict !== 'unjudged') shared.verdict = record.verdict;
  }
  candidateCounts = applyCandidateCounts(cases, countedBoard === board ? candidateCounts : undefined);
  countedBoard = board;
  const alerts = cases.filter(row => row.kind === 'Alert');
  for (const row of cases) {
    if (row.kind !== 'Episode') continue;
    const codes = new Set(row.related.map(record => record.code));
    row.overlappingAlerts = alerts.filter(alert => alert.related.some(record => codes.has(record.code)));
    row.linkedAlerts = row.overlappingAlerts.length;
  }
  return { transactions: [...transactions.values()], cases, mine: cases.filter(row => row.assigned), businessAt: board.businessAt };
}

export const liveSource = () => source ?? empty;
// 새 Episode가 받을 ID. 서버가 미리 잡아 준 번호와 지금 업무일로 만든다.
export const liveNextEpisodeCode = () => board
  ? caseCode({ kind: 'EPISODE', createdAt: board.businessAt, caseId: board.nextEpisodeId }) : '';
export const liveSourceLoaded = () => Boolean(source);
export const liveCodes = prefix => prefix === 'T' ? [] : liveSource().cases
  .filter(row => row.code.startsWith(`${prefix}-`)).map(row => row.code);

export function loadLiveSource() {
  loading ??= getJson('/api/v1/review/board').then(next => {
    board = next;
    loadedAt = Date.now();
    applyLocalChanges();
    source = build();
    return source;
  }).finally(() => { loading = undefined; });
  return loading;
}

const createdOrder = (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.caseId - left.caseId;

// Episode 와 그 Alert 는 판정·구성이 서로 이어져 있어(Alert 거래의 판정은 Episode 판정을 따른다) 함께 받는다.
function relatedCaseIds(caseIds) {
  const asked = new Set(caseIds.filter(Number.isSafeInteger));
  const ids = new Set(asked);
  const episodes = (board?.cases ?? []).filter(item => item.kind === 'EPISODE');
  for (const item of board?.cases ?? []) if (asked.has(item.caseId) && item.episodeId) ids.add(item.episodeId);
  for (const episode of episodes) {
    const linked = episode.linkedAlertIds ?? [];
    if (!ids.has(episode.caseId) && !linked.some(id => asked.has(id))) continue;
    ids.add(episode.caseId);
    for (const alertId of linked) ids.add(alertId);
  }
  return [...ids].sort((left, right) => left - right);
}

/**
 * 내 동작(거래 빼기·옮기기, Episode 편입·해제, 업무 요청)으로 바뀐 사건만 다시 받아 받아 둔 board 에 끼운다.
 * 다른 사람의 변경은 board 표식 확인(liveBoardChanged)으로 따로 받는다. 받아 둔 board 가 없으면 전체를 받는다.
 */
export async function refreshLiveCases(caseIds) {
  // 동작 전에 출발한 전체 받기가 있으면 그 응답이 뒤늦게 덮지 않도록 먼저 끝내고 받는다.
  if (loading) await loading.catch(() => undefined);
  if (!board) return loadLiveSource();
  const ids = relatedCaseIds(caseIds);
  if (!ids.length) return liveSource();
  const part = await getJson('/api/v1/review/board/cases', { ids: ids.join(',') });
  if (!board) return liveSource();
  const replaced = new Set([...part.missingIds, ...part.cases.map(item => item.caseId)]);
  const transactions = new Map(board.transactions.map(row => [row.txId, row]));
  for (const row of part.transactions) transactions.set(row.txId, row);
  board = {
    ...board, businessAt: part.businessAt,
    cases: [...board.cases.filter(item => !replaced.has(item.caseId)), ...part.cases].sort(createdOrder),
    transactions: [...transactions.values()].sort((left, right) => left.txId - right.txId),
  };
  applyLocalChanges();
  source = build();
  return source;
}

/** 서버의 board 표식이 받아 둔 board 와 다른지. 다르면 board 를 다시 받아야 한다. */
export async function liveBoardChanged() {
  if (!board) return true;
  const { version } = await getJson('/api/v1/review/board/version');
  return version !== board.version;
}

// 읽음 표시처럼 브라우저에만 있는 상태가 바뀌면 받은 응답으로 행을 다시 만든다.
export function rebuildLiveSource() {
  if (board) source = build();
  return liveSource();
}

/** 마지막으로 board 를 받은 시각(ms). 화면의 'N분 전 기준' 표시에 쓴다. */
export const liveLoadedAt = () => loadedAt;

export function resetLiveSource() {
  board = undefined;
  loadedAt = undefined;
  candidateCounts = undefined;
  countedBoard = undefined;
  source = undefined;
  startedLocally.clear();
  judgedLocally.clear();
}
