import { beforeEach, expect, test, vi } from 'vitest';

const day = value => new Date(`${value}T00:00:00`);
const transfer = { code: 'T-230905-00000007', date: day('2023-09-05'), hour: 2, score: 91, suspicious: true };
const alert = { code: 'A-230906-000005', kind: 'Alert', date: day('2023-09-06'), status: '처리 중', open: true, assigned: true,
  elapsed: 3, score: 95, hour: 1, pattern: 'Cycle 80%', related: [transfer] };
const other = { ...alert, code: 'A-230907-000006', date: day('2023-09-07'), assigned: false, related: [] };
const source = { businessAt: '2023-09-08T09:00:00Z', cases: [alert, other], mine: [alert], transactions: [transfer] };
const ledger = {
  days: Array.from({ length: 8 }, (_, index) => ({
    date: `2023-09-0${index + 1}`, total: 0, suspicious: 0, linkedSuspicious: 0, newAccounts: 0, newOwners: 0,
  })).map(row => ({ ...row,
    ...({
      '2023-09-05': { total: 40, suspicious: 4, linkedSuspicious: 3, newAccounts: 6, newOwners: 2 },
      '2023-09-06': { total: 10, newAccounts: 1 },
    }[row.date]),
  })),
  types: [{ type: 'Cycle', count: 3 }, { type: 'NON_PATTERN', count: 1 }],
  hours: [{ hour: 3, total: 5, suspicious: 0 }, { hour: 9, total: 30, suspicious: 3 }, { hour: 18, total: 15, suspicious: 1 }],
  scores: [{ scorePct: 75, count: 1 }, { scorePct: 95, count: 3 }],
};
const getJson = vi.fn(async () => ledger);

beforeEach(() => {
  getJson.mockClear();
  vi.doMock('@/api/common', () => ({ getJson }));
});

test('whole view reads ledger counts from the server and work metrics from the cases', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const data = await liveDashboardResponse(source, {});

  expect(getJson).toHaveBeenCalledWith('/api/v1/dashboard/transaction-days?from=2023-09-01&to=2023-09-08');
  expect(data.period).toEqual({ from: '2023-09-01', to: '2023-09-08' });
  expect(data.transactions.length).toBe(50);
  expect(data.suspicious.length).toBe(4);
  expect(data).toMatchObject({ linked: 3, unlinked: 1, coverageScope: 'institution' });
  expect(data.patterns).toEqual([{ label: 'Cycle', count: 3 }, { label: '미분류', count: 1 }]);
  expect(data.operationalDaily.find(row => row.date === '2023-09-05')).toMatchObject({ total: 40, suspicious: 4, linked: 3, unlinked: 1 });
  expect(data.operationalDaily.find(row => row.date === '2023-09-06')).toMatchObject({ alerts: 1, openAlerts: 1 });
  expect(data.alertCases).toHaveLength(2);
  expect(data.highRisk).toBe(1);
  // 신규 계좌·소유주, 시간대별, 점수 구간별 수도 서버 집계에서 온다.
  expect(data).toMatchObject({ newAccounts: 7, newOwners: 2 });
  expect(data.hourly[0]).toMatchObject({ label: '09:00', total: 30, suspicious: 3 });
  expect(data.hourly[9]).toMatchObject({ label: '18:00', total: 15, suspicious: 1 });
  expect(data.flags.map(flag => [flag.key, flag.count])).toEqual([['high', 3], ['medium', 1], ['low', 0]]);
});

test('personal overdue counts start after day three and retain the Alert and Episode counts', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const lateAlert = { ...alert, code: 'A-overdue', elapsed: 4 };
  const lateEpisode = { ...alert, code: 'E-overdue', kind: 'Episode', elapsed: 4 };
  const completed = { ...lateEpisode, code: 'E-completed', open: false, status: '처리 완료' };
  const mine = [alert, lateAlert, lateEpisode, completed];
  const data = await liveDashboardResponse({ ...source, cases: [...mine, other], mine }, { mine: true });

  expect(data).toMatchObject({ unfinished: 3, overdue: 2, overdueAlerts: 1, overdueEpisodes: 1, urgent: 1 });
  expect(data.hourly.reduce((total, row) => total + row.overdue, 0)).toBe(data.overdue);
});

test('personal today counts only my independent work at the business day, whatever the selected range', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const created = '2023-09-06T01:00:00Z';
  const unread = { ...alert, code: 'A-unread', status: '처리 전', unread: true, elapsed: 1, createdAt: created };
  const late = { ...alert, code: 'A-late', elapsed: 4, reviewDueOn: '2023-09-07', createdAt: created };
  const dueToday = { ...alert, code: 'A-due-today', elapsed: 0, reviewDueOn: '2023-09-08', createdAt: created };
  const member = { ...alert, code: 'A-member', elapsed: 9, unread: true, status: '처리 전', createdAt: created };
  const episode = { ...alert, kind: 'Episode', code: 'E-mine', elapsed: 2, linkedAlertCodes: [member.code], createdAt: created };
  const judgedNormal = { ...alert, code: 'A-normal', open: false, status: '처리 완료', verdict: 'normal',
    createdAt: created, completedAt: '2023-09-08T01:00:00Z' };
  const judgedAbnormal = { ...judgedNormal, code: 'E-abnormal', kind: 'Episode', verdict: 'abnormal', linkedAlertCodes: [] };
  const judgedYesterday = { ...judgedNormal, code: 'A-yesterday', completedAt: '2023-09-07T01:00:00Z' };
  const future = { ...alert, code: 'A-future', createdAt: '2023-09-08T10:00:00Z' };
  const mine = [unread, late, dueToday, member, episode, judgedNormal, judgedAbnormal, judgedYesterday, future];
  const range = { from: day('2023-09-01'), to: day('2023-09-02') };
  const data = await liveDashboardResponse({ ...source, cases: [...mine, other], mine }, { mine: true, range });

  expect(data.personalSnapshot).toEqual({
    date: '2023-09-08', unread: 1, pending: 1, inProgress: 3, overdue3Days: 1, pastDue: 1,
    judged: 2, judgedNormal: 1, judgedSuspicious: 1,
  });
  expect((await liveDashboardResponse(source, {})).personalSnapshot).toBeUndefined();
});

test('institution workload counts independent Alerts and Episodes once per assignment', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const first = { ...alert, assigneeId: 11, assigneeName: '분석가 A', assignedAt: '2023-09-06T06:00:00Z' };
  const second = { ...other, assigneeId: 12, assigneeName: '분석가 B', elapsed: 4, assignedAt: '2023-08-31T15:00:00Z' };
  const member = { ...first, code: 'A-member', elapsed: 5 };
  const episode = { ...first, kind: 'Episode', code: 'E-linked', elapsed: 4, linkedAlertCodes: [member.code] };
  const closed = { ...episode, code: 'E-closed', open: false, assignedAt: '2023-08-31T14:59:59Z' };
  getJson.mockResolvedValueOnce(ledger).mockResolvedValueOnce([
    { id: 11, name: '분석가 A', role: 'STAFF' }, { id: 12, name: '분석가 B', role: 'STAFF' },
    { id: 13, name: '분석가 C', role: 'STAFF' }, { id: 1, name: '관리자', role: 'ADMIN' },
  ]);
  const data = await liveDashboardResponse({ ...source, cases: [first, second, member, episode, closed] });

  expect(data.institutionWorkload).toMatchObject({
    total: 3,
    byAssignee: [
      { name: '분석가 A', total: 2, assignments: 3, overdue: 1 },
      { name: '분석가 B', total: 1, assignments: 1, overdue: 1 },
      { name: '분석가 C', total: 0, assignments: 0, overdue: 0 },
    ],
    staffCount: 3,
    equalAssignments: 4 / 3,
    overdue: [{ code: second.code }, { code: episode.code }],
  });
});

test('institution coverage stays unavailable when a server day omits its linked count', async () => {
  getJson.mockResolvedValueOnce({ ...ledger, days: ledger.days.map(row => ({ ...row, linkedSuspicious: undefined })) });
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  expect(await liveDashboardResponse(source, {})).toMatchObject({ linked: null, unlinked: null, coverageScope: 'institution' });
});

test('my view counts only the evidence of my cases without asking the server', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const data = await liveDashboardResponse(source, { mine: true });

  expect(getJson).not.toHaveBeenCalled();
  expect(data.cases).toEqual([alert]);
  expect(data.transactions).toEqual([transfer]);
  expect(data.suspicious).toEqual([transfer]);
  expect(data).toMatchObject({ linked: 1, unlinked: 0, coverageScope: 'case-evidence' });
  expect(data.flags.find(flag => flag.key === 'high').count).toBe(1);
  expect(data.patterns).toEqual([{ label: 'Cycle', count: 1 }]);
});

test('institution case filters keep both coverage counts in the same evidence subset', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const episode = { ...alert, kind: 'Episode', code: 'E-selected', date: day('2023-09-05') };
  const range = { from: day('2023-09-05'), to: day('2023-09-05') };
  const data = await liveDashboardResponse(
    { ...source, cases: [alert, other, episode] }, { rows: [episode], population: [alert, episode], range },
  );
  expect(getJson.mock.calls).toEqual([['/api/v1/demo/users'], ['/api/v1/dashboard/summary', { from: '2023-09-08', to: '2023-09-08' }]]);
  expect(data.suspicious).toEqual([transfer]);
  expect(data).toMatchObject({ dataSource: 'live', linked: 1, unlinked: 0, coverageScope: 'case-evidence' });
});

test('today and the priority queue use the business-day snapshot while patterns follow the selected range', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const cases = [
    { ...alert, elapsed: 7, createdAt: '2023-09-06T01:00:00Z' },
    { ...other, code: 'A-member', elapsed: 12, createdAt: '2023-09-07T15:00:00Z', date: day('2023-09-08') },
    { ...alert, kind: 'Episode', code: 'E-member', score: 60, elapsed: 6,
      createdAt: '2023-09-06T02:00:00Z', linkedAlertCodes: ['A-member'] },
    { ...other, code: 'A-created', elapsed: 0, createdAt: '2023-09-08T00:00:00Z', date: day('2023-09-08') },
    { ...other, code: 'A-closed', status: '처리 완료', open: false, createdAt: '2023-09-07T16:00:00Z',
      completedAt: '2023-09-07T17:00:00Z', date: day('2023-09-08') },
  ];
  const projection = { businessAt: source.businessAt,
    pipeline: { data: { detection: { received: 10, analyzed: 8, suspicious: 3 } } } };
  getJson.mockResolvedValueOnce(ledger).mockResolvedValueOnce([]).mockResolvedValueOnce(projection);
  const dashboard = await liveDashboardResponse({ ...source, cases }, { range: { from: day('2023-09-05'), to: day('2023-09-06') } });
  expect(dashboard.todaySnapshot).toEqual({
    date: '2023-09-08', openAlerts: 2, openEpisodes: 1, createdAlerts: 3, overdue3Days: 2, overdue7Days: 1,
    createdCases: 2, completedCreatedCases: 1, completedCases: 1, completionSampleCount: 1, averageCompletionSeconds: 3600,
    detection: { received: 10, analyzed: 8, suspicious: 3, basis: 'analysis-day' },
  });
  expect(dashboard.priorityCases.map(row => [row.code, row.priorityScore])).toEqual([[alert.code, 665], ['E-member', 360], ['A-created', 0]]);
  expect(dashboard.patternAlertCounts).toEqual([{ label: 'Cycle', count: 1 }]);
});

test('today leaves the detection ratio unavailable when its projection fails', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  getJson.mockResolvedValueOnce(ledger).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('projection unavailable'));
  const data = await liveDashboardResponse(source);
  expect(data.todaySnapshot.detection).toBeNull();
  expect(data.transactions.length).toBe(50);
});

test('creation-day charts use explicit membership and current Episode verdicts outside the date range', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const cases = [
    { ...alert, status: '처리 완료', open: false, episodeCode: 'E-open' },
    { ...other, status: '처리 완료', open: false },
    { ...other, code: 'A-individual', status: '처리 전' },
    { ...alert, kind: 'Episode', code: 'E-open', date: day('2023-09-08'), linkedAlertCodes: [] },
    { ...alert, kind: 'Episode', code: 'E-closed', date: day('2023-09-08'), open: false,
      verdict: 'abnormal', linkedAlertCodes: [other.code], related: [] },
  ];
  const result = await liveDashboardResponse({ ...source, cases }, { range: { from: day('2023-09-05'), to: day('2023-09-07') } });
  expect(result.investigation).toMatchObject({ totalAlerts: 3, individualAlerts: 1, episodeAlerts: 2, linkedEpisodes: 2,
    routes: { individual: { pending: 1 }, episode: { inProgress: 1, done: 1, verdicts: { suspicious: 1 } } } });
  expect(result.dailyAlertStatus).toEqual([
    { date: '2023-09-05', pending: 0, inProgress: 0, done: 0 },
    { date: '2023-09-06', pending: 0, inProgress: 1, done: 0 },
    { date: '2023-09-07', pending: 1, inProgress: 0, done: 1 },
  ]);
  expect(result.dailyIndividualAlertStatus).toEqual([
    { date: '2023-09-05', pending: 0, inProgress: 0, done: 0 },
    { date: '2023-09-06', pending: 0, inProgress: 0, done: 0 },
    { date: '2023-09-07', pending: 1, inProgress: 0, done: 0 },
  ]);
  expect(result.dailyEpisodeStatus.every(row => row.pending + row.inProgress + row.done === 0)).toBe(true);
  expect(result.alertCases[0].status).toBe('처리 완료');
  const both = await liveDashboardResponse({ ...source, cases });
  expect(both.dailyEpisodeStatus.at(-1)).toEqual({ date: '2023-09-08', pending: 0, inProgress: 1, done: 1 });
});

test('case lifecycle uses KST creation and closure event dates separately for Alert and Episode', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const cases = [
    { ...alert, createdAt: '2023-09-06T10:00:00Z', completedAt: '2023-09-06T15:00:00Z', open: false },
    { ...other, kind: 'Episode', code: 'E-before', date: day('2023-09-05'), open: false,
      createdAt: '2023-09-05T14:59:59Z', completedAt: '2023-09-05T15:00:00Z' },
    { ...other, kind: 'Episode', code: 'E-created', createdAt: '2023-09-06T15:00:00Z', open: false,
      status: '처리 완료', completedAt: 'invalid' },
  ];
  const dashboard = await liveDashboardResponse({ ...source, cases }, { range: { from: day('2023-09-06'), to: day('2023-09-07') } });
  expect(dashboard.dailyCaseEvents).toEqual({
    Alert: [{ day: '2023-09-06', incoming: 1, completed: 0 }, { day: '2023-09-07', incoming: 0, completed: 1 }],
    Episode: [{ day: '2023-09-06', incoming: 0, completed: 1 }, { day: '2023-09-07', incoming: 1, completed: 0 }],
  });
  expect(dashboard.daily).toBe(dashboard.dailyCaseEvents.Alert);
});

test('elapsed work uses live case ages and the linked Episode status', async () => {
  const { liveDashboardResponse } = await import('./live-dashboard.js');
  const { countUnfinishedCaseAges } = await import('./dashboard-sla-donut.jsx');
  const cases = [
    { ...alert, code: 'A-less-than-three', elapsed: 2 },
    { ...alert, code: 'A-three', elapsed: 3 },
    { ...alert, code: 'A-six', elapsed: 6 },
    { ...alert, code: 'A-seven', elapsed: 7 },
    { ...alert, code: 'A-member', elapsed: 9, episodeCode: 'E-done' },
    { ...alert, code: 'E-done', kind: 'Episode', open: false, elapsed: 8 },
    { ...alert, code: 'E-open', kind: 'Episode', elapsed: 7 },
  ];
  const data = await liveDashboardResponse({ ...source, cases });
  const alerts = countUnfinishedCaseAges(data.cases, data.investigation.statusByCode, 'Alert');
  const episodes = countUnfinishedCaseAges(data.cases, data.investigation.statusByCode, 'Episode');
  expect(alerts.segments.map(segment => segment.value)).toEqual([2, 2]);
  expect(episodes.segments.map(segment => segment.value)).toEqual([0, 1]);
});
