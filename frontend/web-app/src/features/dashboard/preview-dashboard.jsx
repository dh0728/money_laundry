import React from 'react';
import { Panel } from '../../components/panel';
import { AISummaryPanel } from '../../components/ai-summary-panel';
import { ArrowUpRight, Sparkles } from 'lucide-react';
import CountUp from '../../components/react-bits/CountUp';
import { CaseProgressBoard } from '../investigation/preview-case-card';
import {
  BenchmarkAnalyticsSkeleton, DashboardAnalyticsSkeleton, DashboardBoardSkeleton,
  DashboardFocusGrid, DashboardMetricGrid, LoadingRecommendation, PersonalDashboardOverview,
} from './dashboard-layout';
import { ibmLaundering, ibmTotal } from '../investigation/ibm-hi-small-aggregate';
import { benchmarkDashboardMetrics } from './benchmark-dashboard-metrics';
import { ActionButton } from '../../components/primary-button';
import { caseCsvDownloadEntry, csvDownloadEntry } from '../../components/query-controls';
import { BoardSectionDownload, SectionDownloadHeading } from '../../components/section-download';
import { Box, Grid, Heading, Stack, Text } from '../../components/layout-primitives';
import { LinkTag, VerdictTag, verdictLabels } from '../../components/semantic-tags';
import { AccountTrailGraph, AccountTrailOmittedEvidence } from '../../components/charts/charts/account-trail-graph';
import { StagedSankey } from '../../components/charts/charts/sankey/staged-sankey';
import { previewJudgmentReason } from '../investigation/case-judgment-data';
import { workRequestUserName } from '../investigation/preview-work-requests';
import { personalInvestigationFlow, share as compactShare, statusLabels } from './dashboard-flows';
import { DashboardRuleHits } from './dashboard-rule-hits';
import { Meter } from '../../components/meter';
import { DashboardAiSummary, useDashboardAiSummary } from './dashboard-ai-summary';
import './dashboard-today-summary.css';

const formatter = new Intl.NumberFormat('ko-KR');
const count = value => `${formatter.format(value)}건`;
const smallPercent = new Intl.NumberFormat('ko-KR', { style: 'percent', maximumFractionDigits: 3 });
const share = (value, total) => total ? smallPercent.format(value / total) : '—';
const animated = new Set();
const Analytics = React.lazy(() => import('./dashboard-analytics').then(module => ({ default: module.Analytics })));
const BenchmarkCharts = React.lazy(() => import('./dashboard-analytics').then(module => ({ default: module.BenchmarkCharts })));

function Metric({ item, reduced }) {
  const { label, value, unit, detail, key } = item;
  const formatted = typeof value === 'number' ? formatter.format(value) : value;
  return <Box className="dashboard-metric">
    <Heading level={3}>{label}</Heading>
    <Box className="dashboard-metric-reading">
      <Text as="strong" className="dashboard-metric-value" data-wide-value={formatted.length >= 8 || undefined}>
        {typeof value === 'number' && !reduced && !animated.has(key)
          ? <CountUp to={value} className="count-up-fast" trigger="view" separator="," onEnd={() => animated.add(key)} />
          : formatted}
        {unit && <Text as="small">{unit}</Text>}
      </Text>
    </Box>
    {detail && <Text>{detail}</Text>}
  </Box>;
}

function Metrics({ items, appearance }) {
  return <DashboardMetricGrid items={items.map(item => ({
    id: item.key,
    content: <Metric item={item} reduced={appearance.reduced} />,
  }))} appearance={appearance} />;
}

// asOfDate 가 있으면 지난 기준일의 요약이다. 그날을 "당일"이라 부른다.
function DashboardTodaySummary({ snapshot, dataSource, asOfDate }) {
  if (!snapshot?.date) return null;
  const day = asOfDate ? '당일' : '오늘';
  const { detection, date, openAlerts, openEpisodes, createdAlerts, overdue3Days, overdue7Days,
    createdCases, completedCreatedCases } = snapshot;
  const openWork = openAlerts + openEpisodes;
  const detectionLabel = detection?.basis === 'transaction-day' ? '거래일 기준' : '오늘 분석 완료 거래 기준';
  const noDetection = detection?.basis === 'transaction-day' ? `${day} 거래가 없습니다.` : `${day} 분석된 거래가 없습니다.`;
  // 값이 0이면 색을 빼고, 집계가 없으면 숫자 대신 이유를 적는다. 카드 바탕색은 tone을 옅게 깐 것이다.
  const handledRate = compactShare(completedCreatedCases, createdCases);
  const suspiciousRate = detection ? compactShare(detection.suspicious, detection.analyzed) : '—';
  const items = [
    { title: '개별 미처리 Alert', value: count(openAlerts), detail: `${day} 생성 ${count(createdAlerts)}`,
      tone: openAlerts > 0 ? 'in-progress' : undefined, quiet: !openAlerts, chartValue: openAlerts, chartTotal: openWork },
    { title: '장기 미처리', value: count(overdue3Days), detail: `3일 초과, 7일 이상 ${count(overdue7Days)}`,
      tone: overdue3Days > 0 ? 'suspect' : undefined, quiet: !overdue3Days, chartValue: overdue3Days, chartTotal: openWork },
    { title: '진행 Episode', value: count(openEpisodes), tone: openEpisodes > 0 ? 'in-progress' : undefined, quiet: !openEpisodes,
      chartValue: openEpisodes, chartTotal: openWork },
    { title: `${day} 처리율`, value: handledRate, emptyReason: handledRate === '—' ? `${day} 생성된 업무가 없습니다.` : undefined,
      tone: 'done', chartValue: completedCreatedCases, chartTotal: createdCases },
    { title: `${day} 의심 비율`, value: suspiciousRate,
      emptyReason: suspiciousRate === '—' ? (detection ? noDetection : `${day} 분석 집계가 없습니다.`) : undefined,
      tone: 'suspect', chartValue: detection?.suspicious, chartTotal: detection?.analyzed, basis: detectionLabel },
  ];

  return <TodayMetricCards items={items} dataSource={dataSource} date={date} asOfDate={asOfDate} />;
}

// 지표마다 패널 한 장으로 나눈다. 묶음 제목은 섹션 제목 "오늘 할 일"이 맡아서 패널 제목은 두지 않는다.
function TodayMetricCards({ items, dataSource, date, asOfDate, className }) {
  return <Stack as="section" className="dashboard-today-summary" aria-label={asOfDate ? `${asOfDate} 업무` : '오늘의 업무'}>
    {dataSource === 'sample' && <Text className="dashboard-note">샘플 · {date}</Text>}
    <Grid columns={items.length} className={['dashboard-today-metrics', className].filter(Boolean).join(' ')}>
      {items.map(({ title, value, detail, tone, quiet, emptyReason, chartValue, chartTotal, basis }) => <Panel as="article" key={title}
        data-kpi-tone={emptyReason ? undefined : tone} data-kpi-quiet={quiet || undefined}>
        <Stack>
          <Text as="span">{title}</Text>
          {emptyReason ? <Text as="span" className="dashboard-today-empty">집계 없음</Text> : <Text as="strong">{value}</Text>}
          {!emptyReason && chartTotal > 0 && <Meter min={0} max={chartTotal} value={chartValue}
            aria-label={basis ? `${title} · ${basis}` : title} aria-valuetext={`${count(chartTotal)} 중 ${count(chartValue)}`} />}
          {(emptyReason ?? detail) && <Text className="dashboard-note">{emptyReason ?? detail}</Text>}
        </Stack>
      </Panel>)}
    </Grid>
  </Stack>;
}

// 개인 대시보드의 오늘 할 일: 새로 받음 → 남음 → 늦음 → 오늘 끝냄 순서로 둔다. 막대는 남은 업무 중 비율이다.
function PersonalTodaySummary({ snapshot, dataSource, asOfDate }) {
  if (!snapshot?.date) return null;
  const day = asOfDate ? '당일' : '오늘';
  const { date, unread, pending, inProgress, overdue3Days, pastDue, judged, judgedNormal, judgedSuspicious } = snapshot;
  const open = pending + inProgress;
  const items = [
    { title: '새 업무', value: count(unread), detail: '읽기 전',
      tone: unread > 0 ? 'pending' : undefined, quiet: !unread, chartValue: unread, chartTotal: open },
    { title: '남은 업무', value: count(open), detail: `처리 전 ${count(pending)}, 처리 중 ${count(inProgress)}`,
      tone: open > 0 ? 'in-progress' : undefined, quiet: !open, chartValue: inProgress, chartTotal: open },
    { title: '장기 미처리', value: count(overdue3Days), detail: `3일 초과, 기한 지남 ${count(pastDue)}`,
      tone: overdue3Days > 0 ? 'suspect' : undefined, quiet: !overdue3Days, chartValue: overdue3Days, chartTotal: open },
    { title: `${day} 판정`, value: count(judged), detail: `정상 ${count(judgedNormal)}, 이상 ${count(judgedSuspicious)}`,
      tone: judged > 0 ? 'done' : undefined, quiet: !judged, chartValue: judged, chartTotal: judged + open },
  ];
  return <TodayMetricCards items={items} dataSource={dataSource} date={date} asOfDate={asOfDate} className="dashboard-today-metrics-four" />;
}

const personalStages = ['배정 업무', '착수', '판정'];
const historyClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short',
});

function PersonalInvestigation({ data, reduced }) {
  const flow = personalInvestigationFlow(data.mine, data.investigation);
  return <Panel as="article" className="dashboard-chart dashboard-personal-flow">
    <SectionDownloadHeading downloadLabel={flow.hasData ? '내 담당 업무 처리 흐름' : undefined}>내 담당 업무 처리 흐름</SectionDownloadHeading>
    {flow.hasData ? <StagedSankey data={flow} stages={personalStages} label="내 담당 업무 처리 흐름" reduced={reduced} />
      : <Text className="dashboard-note">조회 조건에 맞는 배정 업무가 없습니다.</Text>}
  </Panel>;
}

function WorkHistoryPanel({ title, entries, empty, renderEntry, exportFile, exportColumns, exportRow }) {
  const downloads = entries?.length ? [csvDownloadEntry(title, exportFile, ['시각 (KST)', '업무 ID', ...exportColumns],
    entries.map(entry => [historyClock.format(new Date(entry.at)), entry.code, ...exportRow(entry)]))] : [];
  return <Panel as="section" className="dashboard-chart dashboard-personal-history">
    <SectionDownloadHeading entries={downloads}>{title}</SectionDownloadHeading>
    {entries?.length ? <>
      <Text className="dashboard-note">한국 표준시</Text>
      <Box as="ol" className="dashboard-work-history" aria-label={title} tabIndex={0}>
        {entries.map(entry => <Box as="li" key={entry.id}>
          <Stack>
            <Stack direction="row" wrap align="center">
              {renderEntry(entry)}
              <Text as="time" className="dashboard-note dashboard-history-time" dateTime={entry.at}>
                {historyClock.format(new Date(entry.at))}
              </Text>
            </Stack>
            {entry.judgment?.reason && <Text as="span">{previewJudgmentReason(entry.judgment)}</Text>}
          </Stack>
        </Box>)}
      </Box>
    </> : <Text className="dashboard-note">{entries === null ? '담당 변경 기록을 불러오지 못했습니다.' : empty}</Text>}
  </Panel>;
}

function AssignmentHistoryEntry({ entry }) {
  const { code, incoming, previous, next } = entry;
  const sender = incoming ? workRequestUserName(previous) : '나';
  const recipient = incoming ? '나' : workRequestUserName(next);

  return <>
    <Text as="strong">{incoming ? '받음' : '넘김'}</Text>
    <Stack direction="row" wrap align="center">
      <Text as="span">{sender} →</Text>
      <LinkTag code={code} />
      <Text as="span">→ {recipient}</Text>
    </Stack>
  </>;
}

function EvidenceRecord({ evidence, direction }) {
  const { record, transaction } = evidence;
  const amount = Number.isFinite(transaction.amount) && transaction.currency
    ? `${formatter.format(transaction.amount)} ${transaction.currency}` : undefined;
  return <Box as="li" className="dashboard-trail-record">
    <Stack>
      <Text as="strong">{direction}</Text>
      <Stack direction="row" wrap align="center">
        <LinkTag code={record.code} />
        <LinkTag code={transaction.code} />
      </Stack>
      <Text as="span">{[`${transaction.from.code} → ${transaction.to.code}`, transaction.timestamp.slice(5), amount]
        .filter(Boolean).join(', ')}</Text>
    </Stack>
  </Box>;
}

function timeBetweenTransactions(trail) {
  const minutes = Math.floor((trail.sent.time - trail.received.time) / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes % 1440 / 60);
  const remainder = minutes % 60;
  return [days && `${days}일`, hours && `${hours}시간`, remainder && `${remainder}분`]
    .filter(Boolean).join(' ') || '1분 이내';
}

function DashboardSummary({ trail, reduced, showContext }) {
  const downloads = trail ? [csvDownloadEntry('분석 추천 근거 거래', 'recommendation-evidence',
    ['순서', '업무 ID', '거래 ID', '송금 계좌', '수취 계좌', '시각 (KST)', '금액', '통화'],
    [trail.received, trail.sent].map(({ record, transaction }, index) => [
      index + 1, record.code, transaction.code, transaction.from.code, transaction.to.code,
      transaction.timestamp, transaction.amount, transaction.currency,
    ]))] : [];
  return <AISummaryPanel as="section" reduced={reduced} className="dashboard-priority-panel">
    <SectionDownloadHeading headingClassName="dashboard-priority-heading" downloadLabel={trail ? '분석 추천' : undefined}
      printLabel={showContext && !trail ? '분석 추천' : undefined}
      entries={downloads} readRoot={host => host.closest('.dashboard-priority-panel').querySelector('.account-trail-network')}>
      <Sparkles className="icon" aria-hidden="true" />분석 추천
    </SectionDownloadHeading>
    {trail ? <Stack as="figure" className="dashboard-account-trail">
      <Text as="figcaption" className="dashboard-trail-reason">
        공유 계좌 {trail.account}에서 수취 후 {timeBetweenTransactions(trail)} 만에
        {trail.returned ? ' 원 송금 계좌로 다시 송금' : ' 후속 송금'}
        {trail.sameAmount ? ', 같은 통화와 금액' : ''}
      </Text>
      <AccountTrailGraph key={`${trail.received.transaction.code}/${trail.sent.transaction.code}`} comparison={trail.comparison} focus={trail.account}
        alwaysShowContext={showContext} showOmittedEvidence={!showContext} />
      <Stack className="dashboard-trail-evidence">
        {showContext && <AccountTrailOmittedEvidence count={trail.comparison.omittedTransfers} />}
        <Heading level={3} className="dashboard-trail-step-heading">먼저 확인할 거래</Heading>
        <Box as="ol" className="dashboard-trail-records" aria-label="권장 확인 순서">
          <EvidenceRecord evidence={trail.received} direction="공유 계좌 수취 확인" />
          <EvidenceRecord evidence={trail.sent} direction={trail.returned ? '원 송금 계좌로 향한 후속 거래 확인' : '공유 계좌 후속 송금 확인'} />
        </Box>
      </Stack>
    </Stack> : <Text className="dashboard-trail-empty">조회 범위에서 함께 확인할 Alert·Episode 관계가 없습니다.</Text>}
  </AISummaryPanel>;
}

function interleaveCaseKinds(records) {
  const alerts = records.filter(row => row.kind === 'Alert');
  const episodes = records.filter(row => row.kind === 'Episode');
  return Array.from({ length: Math.max(alerts.length, episodes.length) }, (_, index) =>
    [alerts[index], episodes[index]].filter(Boolean)).flat();
}

// 고른 정렬은 처리 전·처리 중 칸에 적용된다. 처리 완료 칸은 정렬과 상관없이 방금 끝난 업무부터 보인다.
const completionTime = row => Date.parse(row.completedAt ?? row.judgment?.at) || 0;
const recentlyCompleted = rows => rows.toSorted((left, right) => completionTime(right) - completionTime(left));

function WorkBoard({ rows, mine, sort, appearance }) {
  const orderLane = (lane, status) => status === '처리 완료' ? recentlyCompleted(lane)
    : mine && !sort ? interleaveCaseKinds(lane) : lane;
  return <Box as="section" className="dashboard-board" aria-label={mine ? '내 담당 업무' : '업무 상태 보드'}>
    {mine && <Box as="header" className="dashboard-board-heading">
      <Heading id="dashboard-work-title" tabIndex={-1}>내 업무 현황</Heading>
      <Box className="dashboard-board-actions">
        <Box className="query-bar" data-dashboard-sort-host></Box>
        <BoardSectionDownload records={rows} label="내 업무 현황" file="work-board" />
      </Box>
    </Box>}
    <Box className="dashboard-board-scroll">
      <CaseProgressBoard rows={rows} reduced={appearance.reduced} theme={appearance.theme} showAssignee={!mine}
        plainCount pageSize={8}
        orderRows={orderLane} />
    </Box>
  </Box>;
}

export function PreviewDashboard({ mine, data, appearance }) {
  const rows = data.board?.content.map(row => {
    const status = data.investigation.statusByCode?.[row.code] ?? row.status;
    return status === row.status ? row : { ...row, status };
  });
  // 전체 대시보드는 서비스 모드에서 AI 요약(종합 위험지수)을 쓰고, 없거나 실패하면 기존 "분석 추천"을 쓴다.
  // AI 요약은 지금 시점 것만 있어서, 지난 기준일(data.asOfDate)을 볼 때는 읽지 않고 "분석 추천"을 쓴다.
  // 읽는 동안에는 빈 자리 표시를 둔다. "분석 추천"을 먼저 그리면 응답이 올 때 카드가 바뀌어 보인다.
  const ai = useDashboardAiSummary(!mine && !data.asOfDate && import.meta.env.VITE_API_MODE === 'live');
  const summary = ai.status === 'loading'
    ? <LoadingRecommendation reduced={appearance.reduced} status="AI 요약 불러오는 중" />
    : ai.status === 'ready' && ai.summary.index.score != null
      ? <DashboardAiSummary summary={ai.summary} reduced={appearance.reduced} />
      : <DashboardSummary trail={data.accountRecommendation} reduced={appearance.reduced} showContext={!mine} />;
  const board = rows ? <WorkBoard rows={rows} mine={mine} sort={data.sort} appearance={appearance} />
    : <DashboardBoardSkeleton showTitle={mine} />;
  const boardEntries = rows?.length ? [caseCsvDownloadEntry('업무 상태 보드', 'work-board', rows)] : [];
  return <Box className="preview-dashboard" data-mine={mine}>
    {mine && data.personalSnapshot && <DashboardFocusGrid className="dashboard-focus-grid dashboard-personal-today">
      <PersonalTodaySummary snapshot={data.personalSnapshot} dataSource={data.dataSource} asOfDate={data.asOfDate} />
    </DashboardFocusGrid>}
    {mine ?<PersonalDashboardOverview recommendation={summary}>
      <PersonalInvestigation data={data} reduced={appearance.reduced} />
      <WorkHistoryPanel title="내 담당 변경 기록" entries={data.workHistory?.assignments} empty="담당자가 바뀐 기록이 없습니다."
        exportFile="assignment-history" exportColumns={['방향', '보낸 담당자', '받은 담당자']}
        exportRow={entry => [entry.incoming ? '받음' : '넘김', workRequestUserName(entry.previous), workRequestUserName(entry.next)]}
        renderEntry={entry => <AssignmentHistoryEntry entry={entry} />} />
      <WorkHistoryPanel title="내 담당 판정 기록" entries={data.workHistory?.judgments} empty="기록된 판정이 없습니다."
        exportFile="personal-judgment-history" exportColumns={['판정', '판정 사유']}
        exportRow={entry => [verdictLabels[entry.verdict], entry.judgment?.reason ? previewJudgmentReason(entry.judgment) : '']}
        renderEntry={entry => <><LinkTag code={entry.code} /><VerdictTag verdict={entry.verdict} /></>} />
    </PersonalDashboardOverview> : (
      <React.Suspense fallback={<DashboardAnalyticsSkeleton reduced={appearance.reduced} />}>
        <Analytics data={data} reduced={appearance.reduced} summary={summary}
          today={<DashboardTodaySummary snapshot={data.todaySnapshot} dataSource={data.dataSource} asOfDate={data.asOfDate} />}
          detectionSources={<DashboardRuleHits dataSource={data.dataSource} asOfDate={data.asOfDate} />}
          board={board} boardEntries={boardEntries} />
      </React.Suspense>
    )}
    {mine && board}
  </Box>;
}

export function BenchmarkDashboard({ mine, dataset, range, appearance }) {
  const { from, to, days, totals, peak } = benchmarkDashboardMetrics(dataset, range);
  const period = from === to ? from : `${from} ~ ${to}`;
  const peakShare = peak ? share(peak.labeled, totals.labeled) : undefined;
  const chartRows = days.map(day => ({ ...day, label: day.date.slice(5).replace('-', '/') }));
  const fullPatternScope = days.length === dataset.days.length
    && totals.transactions === ibmTotal && totals.labeled === ibmLaundering
    && days[0]?.date === '2022-09-01' && days.at(-1)?.date === '2022-09-18';
  const metric = (label, value, detail, unit = '건') => ({
    label, value, unit, detail, key: `benchmark-${label}`,
  });
  const metrics = [
    metric('전체 거래', totals.transactions),
    metric('원본 세탁 라벨 거래', totals.labeled),
    metric('원본 세탁 라벨 비율', share(totals.labeled, totals.transactions),
      `${count(totals.labeled)} ÷ ${count(totals.transactions)}`, ''),
    metric('처음 등장한 계좌', totals.newAccounts, `최초 등장 은행 코드 ${formatter.format(totals.newBanks)}개`, '개'),
  ];
  return <Box className="preview-dashboard preview-benchmark-dashboard" data-mine={mine}>
    {mine && <Panel as="article" className="dashboard-personal-status">
      <Heading>내 담당 업무</Heading>
      <Text className="dashboard-note">개인 담당 업무를 표시하려면 기관의 업무 데이터 연결이 필요합니다.</Text>
    </Panel>}
    <Box as="section" className="dashboard-top" aria-label="원본 거래 요약 및 주요 지표">
      <Panel as="article" className="dashboard-summary-card">
        <SectionDownloadHeading entries={totals.transactions ? [csvDownloadEntry('원본 거래 요약', 'ibm-hi-small-summary',
          ['시작일', '종료일', '전체 거래 수', '세탁 라벨 거래 수', '최초 등장 계좌 수', '최초 등장 은행 코드 수', '세탁 라벨 최다 일자', '당일 건수'],
          [[from, to, totals.transactions, totals.labeled, totals.newAccounts, totals.newBanks, peak?.date, peak?.labeled]])] : []}>
          원본 거래 요약
        </SectionDownloadHeading>
        <Text as="strong">{peak ? `${peak.date} 세탁 라벨 ${count(peak.labeled)}`
          : (totals.transactions ? '조회 기간에 세탁 라벨 거래가 없습니다.' : '조회 기간에 거래가 없습니다.')}</Text>
        {peak && <Text>기간 내 최다, 라벨 거래의 {peakShare}</Text>}
        <Text className="dashboard-note">{dataset.source}, {period}, 원본 거래 일자 기준</Text>
        <Box className="dashboard-summary-links">
          <ActionButton className="dashboard-summary-link" as="a" href="/benchmark/ledger?view=table" shape="pill" surface="floating">
            거래 원장 열기 <ArrowUpRight className="icon icon-compact" aria-hidden="true" />
          </ActionButton>
          <ActionButton className="dashboard-summary-link" as="a" href="/dashboard/all" shape="pill">업무 대시보드로 돌아가기</ActionButton>
        </Box>
      </Panel>
      <Metrics items={metrics} appearance={appearance} />
    </Box>
    {chartRows.length > 0 && <React.Suspense fallback={<BenchmarkAnalyticsSkeleton showPatterns={fullPatternScope} />}>
      <BenchmarkCharts chartRows={chartRows} totals={totals} period={period} fullPatternScope={fullPatternScope} reduced={appearance.reduced} />
    </React.Suspense>}
  </Box>;
}
