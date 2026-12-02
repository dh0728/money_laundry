import { reviewStatusLabels as statusLabels } from '../../lib/review-status';
import { isOverdueCaseAge } from '../investigation/case-age.js';

export { statusLabels };

const number = new Intl.NumberFormat('ko-KR');
const percent = new Intl.NumberFormat('ko-KR', { style: 'percent', maximumFractionDigits: 1 });
export const count = value => `${number.format(value)}건`;
export const share = (value, total) => total ? percent.format(value / total) : '—';

export const flowColors = {
  neutral: 'var(--text)',
  normal: 'var(--risk-low)',
  suspect: 'var(--risk-high)',
  unread: 'var(--review-status-unread-accent)',
  pending: 'var(--review-status-pending-accent)',
  inProgress: 'var(--review-status-inProgress-accent)',
  done: 'var(--review-status-done-accent)',
};

export function reviewStatusTotals(rows) {
  const totals = { pending: 0, inProgress: 0, done: 0 };
  for (const row of rows ?? []) {
    totals.pending += row.pending;
    totals.inProgress += row.inProgress;
    totals.done += row.done;
  }
  const unfinished = totals.pending + totals.inProgress;
  return { ...totals, unfinished, total: unfinished + totals.done };
}
// 열 안의 순서: 대기 → 후속 업무가 남은 결과 → 끝난 결과.
const verdictNodes = [
  { key: 'suspicious', label: '이상 판정', color: flowColors.suspect },
  { key: 'normal', label: '정상 종결', color: flowColors.normal },
  { key: 'unclassified', label: '판정 정보 없음', color: flowColors.neutral },
];
// 착수한 업무의 띠는 처리 중 색으로 칠한다. 막대 자리 채움은 링크 투명도(0.3)와 같은 농도로 맞춰 띠가 끊기지 않게 한다.
const passColor = `color-mix(in srgb, ${flowColors.inProgress} 30%, transparent)`;
const passBandColor = flowColors.inProgress;
// 같은 열의 갈래는 색으로 구분한다. Alert와 Episode는 두 차트에서 같은 색을 쓴다. 끝난 갈래 중 확인할 필요가 적은 것은 연한 회색이다.
const kindColors = { Alert: 'var(--alert-standalone-series-accent)', Episode: 'var(--case-comparison-pink)' };
const quietColor = 'color-mix(in srgb, var(--text) 40%, transparent)';
const overdueDetail = value => value > 0 ? `3일 초과 ${count(value)}` : undefined;

function graph() {
  const nodes = [];
  const links = [];
  return {
    nodes, links,
    node(name, stage, value, color, props = {}) {
      return nodes.push({ name, stage, count: value, color, ...props }) - 1;
    },
    link(source, target, value, props = {}) {
      if (value > 0) links.push({ source, target, count: value, ...props });
    },
  };
}

function transactionDetailScale(total, suspicious) {
  if (!suspicious || suspicious / total >= 0.08) return 1;
  const target = (0.08 / 0.92) * (total - suspicious) / suspicious;
  const step = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 5, 10].map(value => value * step).find(value => value >= target);
}

function fixtureBanks(total) {
  const example = [64, 48, 37, 26];
  let previous = 0;
  let cumulative = 0;
  const ranked = example.map((value, index) => {
    cumulative += value;
    const boundary = Math.round(total * cumulative / 175);
    const row = { name: '가상 은행 ' + 'ABCD'[index], value: boundary - previous };
    previous = boundary;
    return row;
  }).filter(row => row.value > 0)
    .sort((left, right) => right.value - left.value || left.name.localeCompare(right.name, 'ko-KR'));
  const leading = ranked.slice(0, 3);
  const remainder = ranked.slice(3).reduce((sum, row) => sum + row.value, 0);
  return remainder ? [...leading, { name: '기타', value: remainder }] : leading;
}

export function transactionFlow(data) {
  const total = data.transactions.length;
  const suspicious = data.suspicious.length;
  const other = total - suspicious;
  const sample = data.dataSource === 'sample';
  const scale = transactionDetailScale(total, suspicious);
  const flow = graph();
  const remainderColor = sample ? flowColors.normal : flowColors.neutral;

  const recipients = sample ? fixtureBanks(total) : [{ name: '은행별 거래 미집계', value: total }];
  const recipientNodes = recipients.map(row => flow.node(row.name, 0, sample ? row.value : null, flowColors.neutral));
  const totalNode = flow.node('전체 거래', 1, total, flowColors.neutral);
  const receivedWeight = total ? (other + suspicious * scale) / total : 1;
  recipients.forEach((row, index) => flow.link(recipientNodes[index], totalNode, row.value, { weight: row.value * receivedWeight }));

  if (other > 0) {
    const otherNode = flow.node(sample ? '정상' : '그 외 거래', 2, other, remainderColor,
      { ratio: share(other, total) });
    flow.link(totalNode, otherNode, other);
  }
  if (suspicious > 0) {
    const suspectNode = flow.node('이상', 2, suspicious, flowColors.suspect,
      { ratio: share(suspicious, total) });
    flow.link(totalNode, suspectNode, suspicious, { weight: suspicious * scale });
    const patterns = data.patterns.filter(row => row.count > 0).sort((a, b) => b.count - a.count);
    const patternTotal = patterns.reduce((sum, row) => sum + row.count, 0);
    if (patternTotal < suspicious) {
      const undetermined = patterns.find(row => row.label === '미분류');
      if (undetermined) {
        const index = patterns.indexOf(undetermined);
        patterns[index] = { ...undetermined, count: undetermined.count + suspicious - patternTotal };
      } else patterns.push({ label: '미분류', count: suspicious - patternTotal });
    }
    if (patternTotal <= suspicious) for (const row of patterns) {
      const pattern = flow.node(row.label, 3, row.count, flowColors.suspect,
        { ratio: share(row.count, suspicious) });
      flow.link(suspectNode, pattern, row.count, { weight: row.count * scale });
    }
  }
  return { ...flow, scale, sample, hasData: total > 0 };
}

/**
 * 생애주기 두 열을 붙인다. 착수 열에는 아직 손대지 않은 대기 업무가 끝나고, 착수한 업무는 막대 없이 지나간다.
 * 판정 열에는 판정 대기와 판정 결과가 놓인다. waits는 착수 열 대기 막대의 [route 키, 이름, 색] 목록이다.
 */
function addLifecycle(flow, sources, stage, { waits, weight = 1 }) {
  const total = pick => sources.reduce((sum, { route }) => sum + pick(route), 0);
  const link = (source, target, value, props) => flow.link(source, target, value, { weight: value * weight, ...props });
  for (const [key, label, color = flowColors.pending] of waits) {
    const value = total(route => route[key]);
    if (value === 0) continue;
    const waiting = flow.node(label, stage, value, color,
      { detail: overdueDetail(total(route => route.overdue?.[key] ?? 0)) });
    for (const { id, route } of sources) link(id, waiting, route[key]);
  }
  const started = total(route => route.inProgress + route.done);
  if (started === 0) return;
  const pass = flow.node('착수', stage, started, passColor, { pass: true });
  for (const { id, route } of sources) link(id, pass, route.inProgress + route.done, { color: passBandColor });
  const inProgress = total(route => route.inProgress);
  if (inProgress > 0) link(pass, flow.node('판정 대기', stage + 1, inProgress, flowColors.inProgress,
    { detail: overdueDetail(total(route => route.overdue?.inProgress ?? 0)) }), inProgress);
  const done = total(route => route.done);
  for (const verdict of verdictNodes) {
    const value = total(route => route.verdicts[verdict.key]);
    if (value > 0) link(pass, flow.node(verdict.label, stage + 1, value, verdict.color, { ratio: share(value, done) }), value);
  }
}

const isOverdueRow = row => Number.isFinite(row.elapsed) && row.elapsed >= 0 && isOverdueCaseAge(row.elapsed);

export function personalInvestigationFlow(mine, { statusByCode, verdictByCode }) {
  const flow = graph();
  const byKind = Map.groupBy(mine, row => row.kind);
  const sources = [];
  for (const [kind, color] of [
    ['Alert', kindColors.Alert],
    ['Episode', kindColors.Episode],
  ]) {
    const cases = byKind.get(kind) ?? [];
    if (!cases.length) continue;
    const route = { unread: 0, pending: 0, inProgress: 0, done: 0, overdue: { unread: 0, pending: 0, inProgress: 0 },
      verdicts: { normal: 0, suspicious: 0, unclassified: 0 } };
    for (const row of cases) {
      const status = statusByCode[row.code] ?? row.status;
      const key = status === '처리 완료' ? 'done' : status === '처리 중' ? 'inProgress' : row.unread ? 'unread' : 'pending';
      route[key]++;
      if (key !== 'done') {
        if (isOverdueRow(row)) route.overdue[key]++;
        continue;
      }
      const verdict = verdictByCode[row.code] ?? row.verdict;
      route.verdicts[verdict === 'normal' ? 'normal' : verdict === 'abnormal' ? 'suspicious' : 'unclassified']++;
    }
    sources.push({ id: flow.node(kind, 0, cases.length, color), route });
  }
  addLifecycle(flow, sources, 1, { waits: [['unread', '미확인', flowColors.unread], ['pending', '착수 대기']] });
  return { ...flow, hasData: sources.length > 0 };
}

export function investigationFlow(data) {
  const flow = graph();
  const status = data.investigation;
  if (!status) return { ...flow, hasData: false };
  const suspicious = data.suspicious.length;
  const linked = data.linked;
  const unlinked = data.unlinked;
  const weight = linked > 0 && status.totalAlerts > 0 ? linked / status.totalAlerts : 1;
  const alerts = status.totalAlerts > 0
    ? flow.node('Alert', 1, status.totalAlerts, flowColors.suspect)
    : null;

  if (suspicious > 0 && linked != null && unlinked != null) {
    const suspect = flow.node('모델 의심 거래', 0, suspicious, flowColors.suspect);
    if (linked > 0) {
      const destination = alerts ?? flow.node('Alert 연결', 1, linked, flowColors.suspect,
        { ratio: share(linked, suspicious) });
      flow.link(suspect, destination, linked, {
        color: flowColors.suspect,
        caption: alerts == null ? undefined : `연결 ${count(linked)} ${share(linked, suspicious)}`,
        note: '같은 거래는 한 번만 집계',
      });
    }
    if (unlinked > 0) {
      const unmatched = flow.node('Alert 미생성', 1, unlinked, quietColor, { ratio: share(unlinked, suspicious) });
      flow.link(suspect, unmatched, unlinked);
    }
  }
  if (alerts == null) return { ...flow, hasData: flow.links.length > 0 };

  const routeNodes = [
    { name: '개별 Alert', route: status.routes.individual, value: status.individualAlerts, color: kindColors.Alert },
    { name: 'Episode 편입', route: status.routes.episode, value: status.episodeAlerts, color: kindColors.Episode,
      detail: `Episode ${count(status.linkedEpisodes)}` },
  ].filter(item => item.value > 0).map(item => ({
    ...item, id: flow.node(item.name, 2, item.value, item.color, { detail: item.detail }),
  }));
  routeNodes.forEach(route => flow.link(alerts, route.id, route.value, { weight: route.value * weight }));

  addLifecycle(flow, routeNodes, 3, { waits: [['pending', '착수 대기']], weight });
  return { ...flow, hasData: true };
}
