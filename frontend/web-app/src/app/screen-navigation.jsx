import React, { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { bindTooltip } from '../components/components.js';
import { previewUrl } from './preview-route.js';
import RubberSegment from '../components/react-bits/RubberSegment';
import { readChartNumber } from '../components/charts/chart-design-values';
import './screen-navigation.css';
import { Box, Text } from '../components/layout-primitives';

let root;
let currentNavigation;

function NavigationSegments({ label, items, active, onSelect, onReselect, reduced, linkTo }) {
  return <RubberSegment
    key={reduced} aria-label={label} size="sm" radius={readChartNumber('--header-nav-radius', 24)} inset={0}
    equalSlots={false} draggable={false}
    tabThroughInactiveItems
    items={items} value={active} onChange={onSelect} onReselect={onReselect} reducedMotion={reduced} linkTo={linkTo}
    trackColor="transparent" thumbColor="var(--selection-surface)"
    textColor="var(--text)" activeTextColor="var(--selection-ink)"
    stretch={30} squash={1} speed={1.2}
  />;
}

function NavGroup({ id, items, label, onRoute, reduced }) {
  function select(value) {
    const host = document.getElementById(id);
    const restoreFocus = host.contains(document.activeElement) && document.activeElement.matches(':focus-visible');
    const item = items.find(item => item.value === value);
    onRoute(item.destination);
    if (!restoreFocus) return;

    const radios = [...(document.getElementById(id)?.querySelectorAll('[role="radio"]') ?? [])];
    const active = radios.findIndex(radio => radio.getAttribute('aria-checked') === 'true');
    const next = radios[active + 1] ?? radios[active - 1];
    if (next) next.focus();
    else document.getElementById('screen-navigation')?.querySelector('a[aria-current]')?.focus({ preventScroll: true });
  }

  // 메뉴에 없는 하위 화면(Alert 생성 설정)에서는 선택돼 보이는 메뉴를 눌러 그 메뉴의 화면으로 돌아간다.
  function reselect(value) {
    const item = items.find(item => item.value === value);
    if (item?.returns) onRoute(item.destination);
  }

  const active = items.find(item => item.active)?.value ?? items[0].value;
  return <Box as="nav" id={id} className="screen-nav-pill segmented-navigation glass" aria-label={label}>
    <NavigationSegments label={label} items={items} active={active} onSelect={select} onReselect={reselect} reduced={reduced} />
  </Box>;
}

function WorkspaceIcons({ items, onRoute, reduced }) {
  const ref = useRef(null);
  useEffect(() => {
    const tooltip = document.getElementById('tooltip');
    const dispose = [...ref.current.querySelectorAll('a')].map(link => bindTooltip(link, tooltip));
    return () => dispose.forEach(unbind => unbind());
  }, [reduced]);
  const active = items.find(item => item.current)?.value ?? '';
  const links = items.map(({ icon: NavIcon, label, value, current }) => ({
    value, current, accessibleLabel: label,
    label: <Text as="span" aria-hidden="true" className="workspace-nav-icon">
      <NavIcon className="icon" aria-hidden="true" />
      <Text as="span" className="workspace-nav-label">{label}</Text>
    </Text>,
  }));
  return <Box as="nav" ref={ref} className="screen-nav-pill segmented-navigation workspace-icon-nav glass" aria-label="주 메뉴">
    <NavigationSegments label="주 메뉴" items={links} active={active} onSelect={onRoute}
      reduced={reduced} linkTo={value => previewUrl({ screen: value })} />
  </Box>;
}

export function WorkspaceNavigation({ global = [], location, primary, secondary = [], onRoute, reduced }) {
  const showLocation = location?.text && (location.record || !global.some(item => item.current));
  const currentLocation = showLocation && <Text as="span" className="screen-location" data-record={location.record || undefined}>
    <Text as="span" className="screen-title-accessible">현재 위치 </Text>
    {location.record ? <Text as="code">{location.text}</Text> : location.text}
  </Text>;
  // 기록 코드(A-…, E-…, T-…)는 탭·보기 방식 뒤 맨 끝에 둔다. 다른 위치 표시는 주 메뉴 바로 뒤에 둔다.
  return <>
    {global.length > 0 && <WorkspaceIcons items={global} onRoute={onRoute} reduced={reduced} />}
    {!location?.record && currentLocation}
    {primary.length > 0 && <NavGroup id="screen-sections" label="세부 화면" items={primary} onRoute={onRoute} reduced={reduced} />}
    {secondary.length > 0 && <NavGroup id="screen-views" label="보기 방식" items={secondary} onRoute={onRoute} reduced={reduced} />}
    {location?.record && currentLocation}
  </>;
}

export function refreshScreenNav() {
  if (!currentNavigation) return;
  const host = document.getElementById('screen-navigation');
  root ??= createRoot(host);
  const [groups, onRoute] = currentNavigation;
  host.hidden = !(groups.global?.length || groups.location?.text || groups.primary.length || groups.secondary?.length);
  flushSync(() => root.render(<WorkspaceNavigation {...groups} onRoute={onRoute}
    reduced={document.documentElement.dataset.reducedMotion === 'true'} />));
}

export function renderScreenNav(groups, onRoute) {
  currentNavigation = [groups, onRoute];
  refreshScreenNav();
}
