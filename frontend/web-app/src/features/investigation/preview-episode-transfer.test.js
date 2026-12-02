import { expect, it } from 'vitest';
import { applyPreviewEpisodeTransfers, bundleConnection, bundleLinkIndex, bundleLinkMetrics, compareBundleLinks, transferBlockReason } from './preview-episode-transfer';

const tx = (code, from, to, amount = 10) => ({ code, from: { code: from }, to: { code: to }, amount, currency: 'USD' });
const alert = (code, related, extra = {}) => ({
  code, kind: 'Alert', assigned: true, open: true, verdict: 'unjudged', episodeCode: '', pattern: 'FAN-OUT 80%', related, ...extra,
});

it('묶을 수 없는 Alert는 이유를 하나씩 받는다', () => {
  const rows = [
    alert('A-1', []),
    alert('A-2', [], { assigned: false }),
    alert('A-3', [], { episodeCode: 'E-1', assigned: false }),
    alert('A-4', [], { verdict: 'normal', open: false }),
  ];
  expect(rows.map(transferBlockReason)).toEqual(['', '다른 담당자', '기존 Episode 소속', '판정 완료']);
});

it('연결 지표는 기준 묶음과의 공유 거래·공유 계좌·거리·직접 송금·같은 패턴을 센다', () => {
  const base = alert('A-1', [tx('T-1', 'a', 'b')]);
  const sharing = alert('A-2', [tx('T-1', 'a', 'b'), tx('T-2', 'b', 'c')], { pattern: 'CYCLE 100%' });
  const flowing = alert('A-3', [tx('T-3', 'x', 'y'), tx('T-4', 'b', 'x', 50)]); // b(기준) → x 송금
  const twoHops = alert('A-4', [tx('T-5', 'y', 'q')]); // b → x → y
  const far = alert('A-5', [tx('T-7', 'm', 'n')]);
  const cases = [base, sharing, flowing, twoHops, far];
  const measure = bundleLinkMetrics(bundleLinkIndex(cases), [base]);

  // T-2(b → c)는 기준 계좌 b와 후보만의 계좌 c 사이 송금이다.
  expect(measure(sharing)).toEqual({ sharedTransactions: 1, sharedAccounts: 2, hops: 0, flowCount: 1, flowAmounts: { USD: 10 }, samePattern: false });
  expect(measure(flowing)).toMatchObject({ sharedTransactions: 0, sharedAccounts: 1, hops: 0, flowCount: 1, flowAmounts: { USD: 50 }, samePattern: true });
  expect(measure(twoHops)).toMatchObject({ sharedAccounts: 0, hops: 2, flowCount: 0 });
  expect(measure(far).hops).toBeNull();
  expect(bundleLinkMetrics(bundleLinkIndex(cases), [])(sharing)).toBeNull();

  const order = [far, twoHops, flowing, sharing].map(row => ({ ...row, link: measure(row) })).sort(compareBundleLinks);
  expect(order.map(row => row.code)).toEqual(['A-2', 'A-3', 'A-4', 'A-5']);
});

it('묶기 연결 요약은 2건 이상이 함께 쓰는 계좌·거래와 어느 업무와도 이어지지 않은 업무를 찾는다', () => {
  const rows = [
    alert('A-1', [tx('T-1', 'a', 'b')]),
    alert('A-2', [tx('T-1', 'a', 'b'), tx('T-2', 'b', 'c')]),
    alert('A-3', [tx('T-3', 'c', 'd')]),
    alert('A-4', [tx('T-4', 'x', 'y')]),
  ];
  expect(bundleConnection(rows)).toEqual({ accounts: ['a', 'b', 'c'], transactions: ['T-1'], isolated: ['A-4'] });
  expect(bundleConnection([rows[3]]).isolated).toEqual([]);
});

it('Episode에 묶인 Alert는 Episode가 열려 있으면 처리 중·판정 전, 종결되면 그 판정을 따른다', () => {
  const episode = extra => ({
    code: 'E-1', kind: 'Episode', open: true, status: '처리 중', verdict: 'unjudged', related: [],
    linkedAlertCodes: ['A-1'], linkedAlertCodesComplete: true, ...extra,
  });
  const alerts = [alert('A-1', [], { status: '처리 전' }), alert('A-2', [], { status: '처리 전' })];
  const rows = cases => new Map(applyPreviewEpisodeTransfers(cases, () => ({})).map(row => [row.code, row]));

  const open = rows([episode(), ...alerts]);
  expect(open.get('A-1')).toMatchObject({ status: '처리 중', verdict: 'unjudged', open: false, episodeCode: 'E-1' });
  expect(open.get('A-2')).toMatchObject({ status: '처리 전', open: true });

  const closed = rows([episode({ open: false, status: '처리 완료', verdict: 'abnormal' }), ...alerts]);
  expect(closed.get('A-1')).toMatchObject({ status: '처리 완료', verdict: 'abnormal', episodeCode: 'E-1' });
});
