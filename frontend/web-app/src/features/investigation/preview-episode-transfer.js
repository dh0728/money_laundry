import { validWorkCode } from '../../app/preview-route.js';

import { episodeFollowedStatus } from './case-episode-follow.js';
import { applyPreviewJudgment } from './case-judgment-data.js';
import { liveNextEpisodeCode } from './live-data.js';

const storageKey = 'aml-radar-preview-episode-transfers';
const isAlert = code => validWorkCode(code) && code.startsWith('A-');
const isEpisode = code => validWorkCode(code) && code.startsWith('E-');
const failure = error => ({ ok: false, error });

function readTransfers() {
  try {
    const rows = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(rows) ? rows.filter(row => isEpisode(row?.code)
      && Array.isArray(row.alerts) && row.alerts.every(isAlert)) : [];
  } catch {
    return [];
  }
}

function storeTransfers(rows, code) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(rows));
    return { ok: true, code };
  } catch {
    return failure('이 탭에 Episode 변경을 저장할 수 없습니다.');
  }
}

export function canManagePreviewEpisodes(user) {
  // 서버 계정(api)의 변경은 layout.js의 saveEpisode가 서버로 보낸다.
  return (user?.source === 'fixture' || user?.source === 'api') && (user.role === 'ADMIN' || user.role === 'STAFF');
}

export function canTransferAlert(row) {
  return row.kind === 'Alert' && row.assigned && row.open && row.verdict === 'unjudged' && !row.episodeCode;
}

// Episode로 묶을 수 없는 이유. 묶을 수 있으면 빈 문자열이다.
export function transferBlockReason(row) {
  if (!row || canTransferAlert(row)) return '';
  if (row.kind !== 'Alert') return 'Alert 아님';
  if (row.episodeCode) return '기존 Episode 소속';
  if (!row.open || row.verdict !== 'unjudged') return '판정 완료';
  return '다른 담당자';
}

// 화면이 받은 모든 업무의 거래로 만든 계좌 연결망. 묶기 창 연결 지표의 바탕이다(원장 전체가 아니라 board 거래만).
export function bundleLinkIndex(cases) {
  const transactions = new Map();
  for (const row of cases) for (const record of row.related ?? []) transactions.set(record.code, record);
  const neighbors = new Map();
  const touching = new Map();
  const link = (account, other, code) => {
    if (!neighbors.has(account)) neighbors.set(account, new Set());
    neighbors.get(account).add(other);
    if (!touching.has(account)) touching.set(account, new Set());
    touching.get(account).add(code);
  };
  for (const [code, record] of transactions) {
    link(record.from.code, record.to.code, code);
    link(record.to.code, record.from.code, code);
  }
  return { transactions, neighbors, touching };
}

const accountsOf = row => new Set((row.related ?? []).flatMap(record => [record.from.code, record.to.code]));
const patternType = row => String(row.pattern ?? '').split(' ')[0];

/**
 * 기준 묶음(지금 고른 업무 전체)과 후보 하나의 연결 지표.
 * 공유 거래·공유 계좌 수, 거리(계좌 공유 0, 거래 한 번 건너면 1, 최대 maxHops, 그 밖은 null),
 * 직접 송금(기준 계좌와 후보만의 계좌 사이에 오간 거래 수·통화별 금액), 같은 패턴 여부.
 * 기준이 비어 있으면 null을 돌려준다.
 */
export function bundleLinkMetrics(index, referenceRows, maxHops = 2) {
  if (!referenceRows.length) return () => null;
  const referenceAccounts = new Set(referenceRows.flatMap(row => [...accountsOf(row)]));
  const referenceTransactions = new Set(referenceRows.flatMap(row => (row.related ?? []).map(record => record.code)));
  const referenceTypes = new Set(referenceRows.filter(row => row.kind === 'Alert').map(patternType));
  const distance = new Map([...referenceAccounts].map(account => [account, 0]));
  let frontier = [...referenceAccounts];
  for (let hop = 1; hop <= maxHops && frontier.length; hop++) {
    const next = [];
    for (const account of frontier) {
      for (const other of index.neighbors.get(account) ?? []) {
        if (distance.has(other)) continue;
        distance.set(other, hop);
        next.push(other);
      }
    }
    frontier = next;
  }
  return row => {
    const accounts = accountsOf(row);
    let hops = null;
    for (const account of accounts) {
      const value = distance.get(account);
      if (value !== undefined && (hops === null || value < hops)) hops = value;
    }
    const flowCodes = new Set();
    for (const account of accounts) {
      if (referenceAccounts.has(account)) continue;
      for (const code of index.touching.get(account) ?? []) {
        const record = index.transactions.get(code);
        const other = record.from.code === account ? record.to.code : record.from.code;
        if (referenceAccounts.has(other)) flowCodes.add(code);
      }
    }
    const flowAmounts = {};
    for (const code of flowCodes) {
      const { amount, currency } = index.transactions.get(code);
      if (Number.isFinite(amount) && currency) flowAmounts[currency] = (flowAmounts[currency] ?? 0) + amount;
    }
    return {
      sharedTransactions: (row.related ?? []).filter(record => referenceTransactions.has(record.code)).length,
      sharedAccounts: [...accounts].filter(account => referenceAccounts.has(account)).length,
      hops,
      flowCount: flowCodes.size,
      flowAmounts,
      samePattern: row.kind === 'Alert' && referenceTypes.has(patternType(row)),
    };
  };
}

// 연결 지표 기본 정렬: 공유 거래 → 공유 계좌 → 직접 송금 → 거리(가까운 순) → ID.
export function compareBundleLinks(left, right) {
  const a = left.link;
  const b = right.link;
  if (!a || !b) return Boolean(b) - Boolean(a) || left.code.localeCompare(right.code);
  return b.sharedTransactions - a.sharedTransactions || b.sharedAccounts - a.sharedAccounts || b.flowCount - a.flowCount
    || (a.hops ?? Infinity) - (b.hops ?? Infinity) || left.code.localeCompare(right.code);
}

// 고른 업무끼리 겹치는 계좌·거래와, 다른 어느 업무와도 겹치지 않는 업무. 2건 미만이면 떨어진 업무를 따지지 않는다.
export function bundleConnection(rows) {
  const accountOwners = new Map();
  const transactionOwners = new Map();
  const add = (map, key, code) => {
    const owners = map.get(key) ?? new Set();
    owners.add(code);
    map.set(key, owners);
  };
  for (const row of rows) {
    for (const record of row.related ?? []) {
      add(transactionOwners, record.code, row.code);
      add(accountOwners, record.from.code, row.code);
      add(accountOwners, record.to.code, row.code);
    }
  }
  const shared = map => [...map].filter(([, owners]) => owners.size > 1);
  const sharedAccounts = shared(accountOwners);
  const sharedTransactions = shared(transactionOwners);
  const linked = new Set([...sharedAccounts, ...sharedTransactions].flatMap(([, owners]) => [...owners]));
  return {
    accounts: sharedAccounts.map(([code]) => code),
    transactions: sharedTransactions.map(([code]) => code),
    isolated: rows.length > 1 ? rows.map(row => row.code).filter(code => !linked.has(code)) : [],
  };
}

export function previewEpisodeWillDissolve(episode, unlinkCount) {
  return episode.linkedAlertCodesComplete && episode.linkedAlertCodes.length - unlinkCount < 2;
}

export function nextPreviewEpisodeCode(cases, alertCode, rows = readTransfers()) {
  if (!isAlert(alertCode)) return '';
  // 서버 데이터를 볼 때는 서버가 미리 잡아 준 번호를 쓴다.
  const reserved = liveNextEpisodeCode();
  if (reserved) return reserved;
  const date = alertCode.split('-')[1];
  const used = new Set([...cases, ...rows].map(row => row.code));
  let sequence = 900000 + rows.length;
  while (used.has(`E-${date}-${sequence}`)) sequence++;
  return `E-${date}-${sequence}`;
}

export function changePreviewEpisode({ cases, alertCodes, episodeCode, expectedNewCode, reason, unlink = false, user }) {
  if (!canManagePreviewEpisodes(user)) return failure('검수 계정에서 사용할 수 있습니다.');
  const comment = reason.trim();
  if (!comment || comment.length > 4000 || !alertCodes.length || new Set(alertCodes).size !== alertCodes.length) {
    return failure('Alert와 변경 사유를 확인해 주세요.');
  }
  const rows = readTransfers();
  const episode = cases.find(row => row.code === episodeCode && row.kind === 'Episode' && row.open);
  const saved = rows.find(row => row.code === episodeCode);
  const members = episode?.linkedAlertCodes ?? saved?.alerts ?? [];
  if (unlink) {
    if (!episode?.assigned || alertCodes.some(code => !members.includes(code))) return failure('연결된 Alert를 다시 선택해 주세요.');
    const remaining = members.filter(code => !alertCodes.includes(code));
    const dissolved = previewEpisodeWillDissolve(episode, alertCodes.length);
    const transfer = { ...saved, code: episodeCode, alerts: dissolved ? [] : remaining, fullMembership: true, dissolved, comment };
    return storeTransfers([...rows.filter(row => row.code !== episodeCode), transfer], episodeCode);
  }
  if (alertCodes.some(code => !cases.some(row => row.code === code && canTransferAlert(row)))) {
    return failure('내 담당 진행 중 Alert를 다시 선택해 주세요.');
  }
  if (episodeCode && !episode) return failure('진행 중인 Episode를 선택해 주세요.');
  if (!episodeCode && alertCodes.length < 2) return failure('새 Episode는 Alert가 2건 이상 필요합니다.');
  const first = cases.find(row => row.code === alertCodes[0]);
  const code = episodeCode || nextPreviewEpisodeCode(cases, first.code, rows);
  if (!episodeCode && code !== expectedNewCode) {
    return failure('생성 예정 ID가 바뀌었습니다. 내용을 다시 확인해 주세요.');
  }
  const transfer = { code, alerts: [...members, ...alertCodes], fullMembership: true, created: saved?.created ?? !episodeCode,
    seed: saved?.seed ?? first.code, comment };
  return storeTransfers([...rows.filter(row => row.code !== code), transfer], code);
}

export function applyPreviewEpisodeTransfers(cases, summarize) {
  const overrides = readTransfers();
  const overridden = new Set(overrides.map(row => row.code));
  const seeds = cases.filter(row => row.kind === 'Episode' && row.linkedAlertCodesComplete && !overridden.has(row.code))
    .map(row => ({ code: row.code, alerts: row.linkedAlertCodes, fullMembership: true, comment: row.episodeComment }));
  const byCode = new Map(cases.map(row => [row.code, row]));
  const memberships = new Map();

  for (const record of [...seeds, ...overrides]) {
    const seed = byCode.get(record.seed);
    const parent = record.created ? seed : byCode.get(record.code);
    if (!parent) continue;
    const complete = !!record.created || parent.linkedAlertCodesComplete === true;
    if (record.dissolved && !complete) continue;
    const previous = complete ? [] : parent.related;
    // Older preview sessions stored only the Alerts added by the user.
    const alerts = !record.fullMembership && !record.created && parent.linkedAlertCodesComplete
      ? [...new Set([...parent.linkedAlertCodes, ...record.alerts])] : record.alerts;
    const linked = alerts.map(code => byCode.get(code)).filter(Boolean);
    const related = record.dissolved ? [] : [...new Map([...previous, ...linked.flatMap(row => row.related)]
      .map(transaction => [transaction.code, transaction])).values()];
    for (const alert of linked) memberships.set(alert.code, record.code);
    byCode.set(record.code, applyPreviewJudgment({ ...parent, ...summarize(related), code: record.code, kind: 'Episode',
      related, linkedAlertCodes: alerts, linkedAlertCodesComplete: complete, episodeComment: record.comment,
      status: record.dissolved ? '처리 완료' : record.created ? '처리 중' : parent.status,
      ...(record.dissolved && { closure: 'dissolved' }),
      open: !record.dissolved && (record.created || parent.open),
      unread: record.created ? false : parent.unread,
      completedAt: record.created ? null : parent.completedAt,
    }));
  }
  // 묶인 Alert는 소속 Episode를 따른다. Episode가 열려 있으면 처리 중·판정 전이다.
  return [...byCode.values()].map(row => {
    const episode = byCode.get(memberships.get(row.code));
    if (!episode) return row;
    return { ...row, open: false, unread: false, status: episodeFollowedStatus(episode), verdict: episode.verdict,
      episodeCode: episode.code };
  });
}
