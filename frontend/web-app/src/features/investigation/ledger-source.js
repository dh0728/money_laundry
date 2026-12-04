import { useEffect, useRef, useState } from 'react';
import { fetchLedgerAccounts, fetchLedgerOwners, fetchLedgerTransactions } from '../../api/liveLedger';
import { ACCOUNTS_PER_OWNER, OWNER_COUNT, accountCode, ownerName, sampleTransactions } from '../../mocks/transaction-fixtures';

export const LEDGER_PAGE_SIZE = 20;

const verdictFromJudgement = { SUSPICIOUS: 'abnormal', NORMAL: 'normal', UNANALYZED: 'unjudged' };
const kstTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** 서버 가명 UUID는 화면에 앞 8자리만 보이고, 요청에는 원래 ID를 그대로 사용한다. */
export const shortId = id => typeof id === 'string' && id.length > 12 ? id.slice(0, 8) : String(id ?? '');

export function pageOf(rows, page = 0, size = LEDGER_PAGE_SIZE) {
  const totalElements = rows.length;
  return {
    content: rows.slice(page * size, (page + 1) * size),
    page, size, totalElements, totalPages: Math.ceil(totalElements / size),
  };
}

const matches = (query, ...values) => {
  const needle = query?.trim().toLocaleLowerCase('ko-KR');
  return !needle || values.some(value => String(value ?? '').toLocaleLowerCase('ko-KR').includes(needle));
};

/** Sample 원장: 소유주 12명 × 계좌 12개 × 거래 6건을 서버와 같은 목록 계약으로 나눈다. */
export function createSampleLedgerSource(codes) {
  const owners = Array.from({ length: OWNER_COUNT }, (_, index) => ({ id: ownerName(index), name: ownerName(index), index }));
  const accounts = owners.flatMap(owner => Array.from({ length: ACCOUNTS_PER_OWNER }, (_, index) => ({
    id: accountCode(owner.index, index), label: accountCode(owner.index, index), ownerId: owner.id, ownerName: owner.name,
    ownerIndex: owner.index, index,
  })));
  const transactionsOf = list => list.flatMap(account => sampleTransactions(codes, account.ownerIndex, account.index)
    .map(record => ({ ...record, id: record.code, openable: true })));
  return {
    kind: 'sample',
    async owners({ query, page }) {
      return pageOf(owners.filter(owner => matches(query, owner.name)), page);
    },
    async accounts({ query, page, owner }) {
      return pageOf(accounts.filter(account => (!owner || account.ownerId === owner)
        && matches(query, account.id, account.ownerName)), page);
    },
    async transactions({ query, page, owner, account }) {
      const scope = account ? accounts.filter(item => item.id === account)
        : owner ? accounts.filter(item => item.ownerId === owner) : accounts;
      return pageOf(transactionsOf(scope).filter(record => matches(query, record.code,
        record.from.code, record.to.code, record.from.owner, record.to.owner, record.method)), page);
    },
    /** 딥링크한 Sample 거래가 보이도록 소유주·계좌·거래 선택과 각 페이지를 찾는다. */
    locate(code) {
      for (const account of accounts) {
        const index = sampleTransactions(codes, account.ownerIndex, account.index).findIndex(record => record.code === code);
        if (index < 0) continue;
        const owner = owners[account.ownerIndex];
        const record = sampleTransactions(codes, account.ownerIndex, account.index)[index];
        const transaction = { ...record, id: record.code, openable: true };
        return {
          owner, account, transaction,
          ownerPage: Math.floor(owner.index / LEDGER_PAGE_SIZE),
          accountPage: Math.floor(account.index / LEDGER_PAGE_SIZE),
          transactionPage: Math.floor(index / LEDGER_PAGE_SIZE),
        };
      }
      return undefined;
    },
  };
}

export function serverTransactionRecord(row, account) {
  const verdict = verdictFromJudgement[row.judgement] ?? 'unjudged';
  const incoming = Boolean(account) && row.toAccountId === account && row.fromAccountId !== account;
  const time = new Date(row.occurredAt);
  return {
    id: String(row.txId),
    code: `T-${row.txId}`,
    openable: false,
    timestamp: Number.isFinite(time.getTime()) ? kstTime.format(time) : String(row.occurredAt ?? ''),
    amount: row.amountPaid,
    currency: row.paymentCurrency,
    method: row.paymentFormat,
    verdict,
    incoming,
    from: { owner: row.fromOwnerName ?? '소유주 미상', code: shortId(row.fromAccountId), id: row.fromAccountId, ownerType: row.fromOwnerType },
    to: { owner: row.toOwnerName ?? '소유주 미상', code: shortId(row.toAccountId), id: row.toAccountId, ownerType: row.toOwnerType },
    alertIds: row.alertIds ?? [],
    episodeIds: row.episodeIds ?? [],
  };
}

/** API.md §7.1·§9.8 원장 조회. page는 0부터, size는 20으로 고정한다. */
export function createServerLedgerSource(api = { fetchLedgerOwners, fetchLedgerAccounts, fetchLedgerTransactions }) {
  // 소유주 유형(ownerTypes)은 소유주·계좌 목록에만 보낸다. 거래 목록은 유형으로 거르지 않는다.
  const filters = (query, page, ownerTypes) => ({
    query: query?.trim() || undefined, page, size: LEDGER_PAGE_SIZE, ...(ownerTypes?.length ? { ownerTypes } : {}),
  });
  return {
    kind: 'server',
    async owners({ query, page, ownerTypes }, active) {
      const result = await api.fetchLedgerOwners(filters(query, page, ownerTypes), active);
      return { ...result, content: result.content.map(row => ({
        id: row.id, name: row.name ?? '소유주 미상', entityType: row.entityType,
      })) };
    },
    async accounts({ query, page, owner, ownerTypes }, active) {
      const result = await api.fetchLedgerAccounts(filters(query, page, ownerTypes), owner, active);
      return { ...result, content: result.content.map(row => ({
        id: row.id, label: shortId(row.id), ownerId: row.ownerId, ownerName: row.ownerName ?? '소유주 미상',
        ownerEntityType: row.ownerEntityType, bankId: row.bankId,
      })) };
    },
    async transactions({ query, page, owner, account }, active) {
      // 계좌를 고르면 계좌 조건을 우선하고, 계좌가 없을 때만 소유주 조건을 보낸다.
      const result = await api.fetchLedgerTransactions(filters(query, page), account, account ? undefined : owner, active);
      return { ...result, content: result.content.map(row => serverTransactionRecord(row, account)) };
    },
    locate: () => undefined,
  };
}

/**
 * 한 목록을 20건씩 보여 준다. loadMore는 다음 page를 이어 붙이고(카드 보기, 펼친 줄),
 * showPage는 그 page 하나로 바꿔 끼운다(통합 테이블 맨 위 단계의 페이지 넘김).
 * 조건(key)이 바뀌면 처음부터 다시 조회하고, 이전 조건·이전 요청의 응답은 버린다(active=false).
 * start는 지금 들고 있는 첫 page 번호다. 이어 붙인 page는 start 다음부터 차례로 쌓인다.
 */
export function useLedgerList(load, key) {
  const [state, setState] = useState({ key, pages: [], start: 0, status: 'loading' });
  const [request, setRequest] = useState({ key, page: 0, attempt: 0, jump: false });
  const current = request.key === key ? request : { key, page: 0, attempt: 0, jump: false };
  if (current !== request) setRequest(current);
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  useEffect(() => {
    let active = true;
    const { page, jump } = current;
    // 이어 붙이기면 앞 page들은 남기고, 처음이거나 바꿔 끼우기면 비우고 받는다.
    const keep = previous => (previous.key === key && !jump && page > previous.start
      ? previous.pages.slice(0, page - previous.start) : null);
    // 페이지를 넘기는 동안에는 지금 페이지를 그대로 두어 표와 넘김 버튼이 깜빡이지 않게 한다.
    setState(previous => {
      const kept = keep(previous);
      if (kept) return { ...previous, pages: kept, status: 'loading-more' };
      if (jump && previous.key === key && previous.pages.length) return { ...previous, status: 'loading-more' };
      return { key, pages: [], start: page, status: 'loading' };
    });
    loadRef.current(page, () => active).then(
      data => {
        if (active) setState(previous => {
          const kept = keep(previous);
          return { key, status: 'success', start: kept ? previous.start : page, pages: [...(kept ?? []), data] };
        });
      },
      error => {
        if (!active || error?.name === 'AbortError') return;
        setState(previous => ({ ...(previous.key === key ? previous : { key, pages: [] }), status: 'error',
          message: error?.problem?.status === 401 ? '로그인이 만료되었습니다. 다시 로그인해 주세요.' : '목록을 불러오지 못했습니다.' }));
      },
    );
    return () => { active = false; };
    // current는 key·page·attempt·jump로만 결정된다.
  }, [key, current.page, current.attempt, current.jump]);
  const own = state.key === key ? state : { pages: [], start: 0, status: 'loading' };
  const last = own.pages.at(-1);
  const next = own.start + own.pages.length;
  return {
    status: own.status,
    message: own.message,
    items: own.pages.flatMap(page => page.content),
    total: last?.totalElements ?? 0,
    loaded: own.pages.length,
    hasMore: Boolean(last) && next < last.totalPages,
    loadMore: () => setRequest({ key, page: next, attempt: 0, jump: false }),
    // 페이지 넘김: 지금 보이는 마지막 page를 '현재 페이지'로 본다.
    page: Math.max(0, next - 1),
    pageCount: last?.totalPages ?? 0,
    showPage: page => setRequest({ key, page, attempt: 0, jump: true }),
    retry: () => setRequest({ ...current, attempt: current.attempt + 1 }),
  };
}

export function useDebouncedValue(value, delay = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (settled === value) return undefined;
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay, settled]);
  return settled;
}
