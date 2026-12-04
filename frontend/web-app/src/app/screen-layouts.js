import { ArrowLeftRight, FilePenLine, FolderSearch, LayoutDashboard, Scale, Siren } from 'lucide-react';
import { BoxHTML, HeadingHTML, PanelHTML, TextHTML } from '../components/components.js';
import { frames } from './screen-frames.js';
import { dashboardRoute, isLedgerScreen, ledgerTableScreen } from './preview-route.js';

const titles = {
  'dashboard/mine': '내 대시보드', 'dashboard/all': '전체 대시보드',
  'rule-engine/draft-list': '룰 목록', 'rule-engine/draft-create': '룰 만들기',
  'rule-engine/draft-backtest': '백테스트', 'rule-engine/draft-list/reason': '변경 사유',
  'rule-engine/alert-settings': 'Alert 생성 설정',
  'add-tab/owner-account-transaction': '소유주·계좌·거래', 'add-tab/alerts-cards': 'Alert 카드',
  [ledgerTableScreen]: '통합 테이블',
  'add-tab/alerts-table': 'Alert 표', 'add-tab/episodes': 'Episode 카드',
  'add-tab/episodes-table': 'Episode 표', 'report/write/table': '보고서 표',
  'report/write/card': '보고서 카드', notifications: '보관함', account: '계정',
};
const detailLabels = {
  overview: '개요', 'overview-allpanel': '개요', 'overview-perpanel': '패널 보기',
  analysis: '분석', related: '관련', judge: '판정', 'judge-single': '단건 판정', 'judge-bundle': '묶음 판정',
};
const variationLabels = {
  owner: '소유주', sankey: '생키', 'staff-readonly': '읽기 전용', 'no-filter': '필터 없음',
  'sidebar-collapsed': '사이드바 닫힘', judged: '판정 완료',
};

export function frameLabel(path) {
  if (titles[path]) return titles[path];
  const [family, type, ...rest] = path.split('/');
  if (family === 'alert' || family === 'episode') {
    const detail = type.replace(/-staff-readonly$/, '');
    const variants = type.endsWith('-staff-readonly') ? ['staff-readonly', ...rest] : rest;
    return [detailLabels[detail], ...variants.map(item => variationLabels[item])].join(' · ');
  }
  const base = path.slice(0, path.lastIndexOf('/'));
  return [titles[base], variationLabels[rest.at(-1)]].filter(Boolean).join(' · ');
}

export const sections = {
  dashboard: dashboardRoute.screen,
  rules: 'rule-engine/draft-list',
  report: 'report/write/table',
  T: 'add-tab/owner-account-transaction',
  A: 'add-tab/alerts-cards',
  E: 'add-tab/episodes',
};

// '조사' 한 메뉴 아래 있던 거래·Alert·Episode를 주 메뉴로 꺼낸다. 목록과 상세가 같은 메뉴에 속해서 한 번에 오간다.
export const workspaceDestinations = [
  { icon: LayoutDashboard, label: '대시보드', value: sections.dashboard, matches: path => path.startsWith('dashboard/') },
  { icon: Scale, label: '룰엔진', value: sections.rules, matches: path => path.startsWith('rule-engine/') },
  { icon: ArrowLeftRight, label: '거래', value: sections.T, matches: isLedgerScreen },
  { icon: Siren, label: 'Alert', value: sections.A, matches: path => /^(?:add-tab\/alerts|alert\/)/.test(path) },
  { icon: FolderSearch, label: 'Episode', value: sections.E, matches: path => /^(?:add-tab\/episodes|episode\/)/.test(path) },
  { icon: FilePenLine, label: '보고서 작성', value: sections.report, matches: path => path.startsWith('report/') },
];

export function currentWorkspace(path) {
  return path ? workspaceDestinations.find(item => item.matches(path)) : undefined;
}

const rows = Object.fromEntries(frames.map(([id, path]) => [path, id]));
const category = path => path.includes('/') ? path.split('/')[0] : 'utility';
const workspaceLabels = {
  dashboard: '대시보드', 'rule-engine': '룰엔진', report: '보고서 작성',
  alert: 'Alert', episode: 'Episode',
};
const navigatorLabels = {
  'dashboard/mine': '개인', 'dashboard/all': '전체',
  'rule-engine/draft-list': '목록', 'rule-engine/draft-create': '만들기',
};
// 상단 메뉴에 두지 않는 룰엔진 화면 → 그 화면에 있을 때 선택된 것으로 보이는 메뉴.
// Alert 생성 설정은 룰 만들기의 템플릿 목록에서 들어간다.
const hiddenRuleScreens = {
  'rule-engine/draft-list/reason': 'rule-engine/draft-list',
  'rule-engine/alert-settings': 'rule-engine/draft-create',
};
const caseTabs = [['overview', '개요'], ['analysis', '분석'], ['related', '관련']];

export function caseRoute(path = '') {
  const [family, detail, ...states] = path.split('/');
  if (family !== 'alert' && family !== 'episode') return undefined;
  const tab = detail === 'analysis' ? 'analysis' :
    detail === 'related' || detail === 'judge-bundle' ? 'related' : 'overview';
  const lens = states.find(state => state === 'owner' || state === 'sankey') ?? 'pattern';
  return { family, detail, tab, lens,
    readOnly: detail === 'overview-staff-readonly' || states.includes('staff-readonly') };
}

function caseTabPath({ family, readOnly, lens }, tab) {
  if (tab === 'overview') {
    if (family === 'episode') return readOnly ? 'episode/overview/staff-readonly' : 'episode/overview';
    return readOnly ? 'alert/overview-staff-readonly' : 'alert/overview-allpanel';
  }
  return `${family}/${tab}${lens === 'pattern' ? '' : `/${lens}`}${readOnly ? '/staff-readonly' : ''}`;
}

const viewModes = [
  { label: '소유주·계좌·거래', card: sections.T, table: ledgerTableScreen },
  { label: 'Alert', card: sections.A, table: 'add-tab/alerts-table' },
  { label: 'Episode', card: sections.E, table: 'add-tab/episodes-table' },
  { label: '보고서 작성', card: 'report/write/card', table: sections.report },
];

function viewMode(path) {
  const base = path.replace(/\/(no-filter|sidebar-collapsed)$/, '');
  return viewModes.find(({ card, table }) => base === card || base === table);
}

function navigationItem(label, destination, active, value = destination) {
  return { label, destination, active, value };
}

function caseNavigation(path, route) {
  let views = [];
  if (route.family === 'alert' && /^overview-(allpanel|perpanel)$/.test(route.detail)) {
    views = [['전체', 'alert/overview-allpanel'], ['패널별', 'alert/overview-perpanel']];
  } else if (route.detail === 'analysis' || route.detail === 'related') {
    views = [
      ['패턴별', caseTabPath({ ...route, lens: 'pattern' }, route.tab)],
      ['소유주별', caseTabPath({ ...route, lens: 'owner' }, route.tab)],
      ['생키', caseTabPath({ ...route, lens: 'sankey' }, route.tab)],
    ];
  }

  return {
    primary: caseTabs.map(([tab, label]) => {
      const active = route.tab === tab;
      return navigationItem(label, active ? path : caseTabPath(route, tab), active, tab);
    }),
    secondary: views.map(([label, destination]) => navigationItem(label, destination, path === destination, label)),
  };
}

export function ScreenNavigation(path, code = '') {
  const family = category(path);
  const area = currentWorkspace(path);
  const listMode = viewMode(path);
  // 표·카드 어느 쪽으로 보든 그 메뉴의 목록 화면이면 현재 페이지로 표시한다.
  const isMenuPage = item => !code && (path === item.value || [listMode?.card, listMode?.table].includes(item.value));
  const global = workspaceDestinations.map(item => ({ ...item,
    current: item === area ? (isMenuPage(item) ? 'page' : 'location') : undefined }));
  const location = code ? { text: code, record: true }
    : { text: workspaceLabels[family] ?? area?.label ?? titles[path] };
  const route = caseRoute(path);
  if (route) return { global, location, ...caseNavigation(path, route) };
  if (family === 'utility') return { global, location, primary: [], secondary: [] };
  const basePath = hiddenRuleScreens[path] ?? path;
  const activeMode = viewMode(path);
  // 거래·Alert·Episode는 주 메뉴에서 고르므로 목록 화면에는 세부 화면 줄을 두지 않고 표·카드만 남긴다.
  const primary = family === 'add-tab' ? [] : frames.filter(([, candidate]) => {
    if (category(candidate) !== family || candidate in hiddenRuleScreens) return false;
    const mode = viewMode(candidate);
    return !mode || candidate === (candidate.startsWith('report/') ? mode.table : mode.card);
  }).map(([, candidate]) => {
    const mode = viewMode(candidate);
    const active = mode ? mode === activeMode : candidate === basePath;
    const label = mode?.label ?? navigatorLabels[candidate] ?? frameLabel(candidate);
    // Alert 생성 설정은 메뉴에 없다. 선택돼 보이는 "만들기"를 누르면 룰 만들기로 돌아간다(returns).
    if (active && path === 'rule-engine/alert-settings') return { ...navigationItem(label, candidate, active, candidate), returns: true };
    return navigationItem(label, active ? path : candidate, active, candidate);
  });
  const suffix = path.match(/\/(no-filter|sidebar-collapsed)$/)?.[0] ?? '';
  const secondary = activeMode ? [['표', activeMode.table], ['카드', activeMode.card]]
    .map(([label, base]) => {
      const destination = rows[base + suffix] ? base + suffix : base;
      return navigationItem(label, destination, destination === path, label);
    }) : [];
  const duplicatesLocation = primary.length === 1 && primary[0].active && primary[0].label === location.text;
  return { global, location, primary: duplicatesLocation ? [] : primary, secondary };
}

const panel = (title, kind = '') => PanelHTML(HeadingHTML(title), kind);
const overlay = title => BoxHTML(HeadingHTML(title), 'class="screen-overlay glass"', 'section');

function Dashboard(path) {
  return BoxHTML('', `data-workflow="dashboard-${path.endsWith('/mine') ? 'mine' : 'all'}"`);
}

function RuleEngine(path) {
  if (path.endsWith('draft-create')) return BoxHTML('', 'data-rule-editor');
  if (path.endsWith('draft-backtest')) return BoxHTML('', 'data-workflow="backtest"');
  if (path.endsWith('alert-settings')) return BoxHTML('', 'data-workflow="alert-settings"');
  return BoxHTML(
    BoxHTML('', `data-workflow="rules-list" data-rule-reason="${path.endsWith('/reason')}"`),
    'class="workflow-rule-overview"',
  );
}

function InvestigationList(path) {
  if (isLedgerScreen(path)) {
    return BoxHTML('', 'data-investigation-component="ledger"');
  }
  const alerts = path.includes('alerts');
  const title = alerts ? 'Alert 목록' : 'Episode 목록';
  const actions = alerts ? BoxHTML('', 'data-workflow="alert-episode-actions"') : '';
  return actions + (path.includes('table')
    ? BoxHTML('', `class="screen-section screen-entries" data-case-list-table="${title}"`, 'section')
    : BoxHTML('', `data-investigation-component="cards" data-label="${title}"`));
}

function CaseDetail(path) {
  const route = caseRoute(path);
  const { detail: type } = route;
  const readOnly = route.readOnly ? BoxHTML('', 'data-workflow="case-readonly"') : '';
  const { lens } = route;
  if (type === 'analysis') {
    return readOnly + BoxHTML('', `data-case-flow="analysis" data-lens="${lens}"`) +
      BoxHTML('', 'data-case-evidence="거래" data-analysis-table') + BoxHTML('', 'data-case-accounts');
  }
  if (type === 'related' || type === 'judge-bundle') {
    return readOnly + BoxHTML(
      BoxHTML('', `data-case-flow="related" data-lens="${lens}"`) +
      BoxHTML('', 'data-case-evidence="연결 거래"') + BoxHTML('', 'data-case-accounts'),
      'class="preview-related-layout"',
    ) +
      (type === 'judge-bundle' ? overlay('묶음 판정') : '');
  }
  if (type === 'judge-single') {
    return readOnly + panel('판단 요약', 'screen-graph') + overlay(path.endsWith('/judged') ? '판정 완료' : '단건 판정');
  }
  const overview = readOnly + BoxHTML('', 'data-workflow="case-overview"');
  if (type.includes('perpanel') || type.includes('readonly')) return overview;
  return overview +
    (type === 'judge' ? overlay('판정') : '');
}

function Report(path) {
  return BoxHTML('', `data-workflow="report" data-report-view="${path.split('/')[2] === 'card' ? 'card' : 'table'}"`);
}

function Utility(path) {
  const title = titles[path];
  return path === 'notifications' ? panel(title) : overlay(title);
}

export function ScreenLayout(path, { code = '', hasQuery = false, showCaseJudgment = false, content: customContent, source } = {}) {
  const categoryName = category(path);
  const route = caseRoute(path);
  const scroll = customContent ? 'page'
    : isLedgerScreen(path) || path === 'alert/overview-perpanel' ? 'wide-panels'
    : categoryName === 'add-tab' ? 'panels' : 'page';
  const content = customContent ?? (route ? CaseDetail(path) : ({
    dashboard: Dashboard, 'rule-engine': RuleEngine, 'add-tab': InvestigationList,
    report: Report, utility: Utility,
  })[categoryName](path));
  const label = frameLabel(path);
  const heading = code ? `${code} · ${label}` : label;
  const judgment = showCaseJudgment && route && !route.readOnly && !route.detail.startsWith('judge');
  const queryRow = BoxHTML(
    hasQuery ? BoxHTML('', 'class="screen-query-tags" data-query-tags') : '',
    'class="screen-query-row"',
  );
  const queryArea = BoxHTML(queryRow +
    (hasQuery ? BoxHTML('', 'class="screen-query-editor" data-query-editor') : ''), 'class="screen-query-area"');
  return BoxHTML(
    HeadingHTML(heading, 'class="screen-title-accessible" tabindex="-1"', 1) +
    (source ? TextHTML(source, 'class="screen-data-source" role="status"', 'p') : '') +
    queryArea +
    content +
    (judgment ? BoxHTML('', 'class="case-judgment-mount" data-workflow="case-judgment"') : ''),
    `class="screen-layout" data-workspace-scroll="${scroll}" data-figma-frame="${screenFrame(path)}"`, 'section',
  );
}

export function screenFrame(path) {
  const referencePath = path === ledgerTableScreen ? sections.T : path.replace('/sankey', '');
  return rows[referencePath] ?? rows[referencePath.replace(/\/staff-readonly$/, '')];
}
