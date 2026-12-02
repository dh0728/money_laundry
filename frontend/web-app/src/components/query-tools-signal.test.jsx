import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DashboardSortHost, QueryBar, setupQueryControls } from './query-controls';
import { SortableTableHead, useTableSort, WorkflowTable } from './workflow-table';
import { TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';

// 조회 도구 줄은 화면 변화를 감시하지 않고, 자기가 읽는 자리를 그리는 쪽의 신호로만 다시 맞춘다.
// 그래서 가만히 둔 화면에서는 도구 줄이 다시 돌지 않고(예전에는 자기 버튼 글자를 다시 쓰며 끝없이 돌았다),
// 대시보드 정렬 자리·표 열 정렬이 바뀌면 그 신호로 따라온다.

const codes = ['A-261111-001042', 'A-261111-001051', 'A-261111-001060', 'E-261111-000001'];
const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
const frames = async count => { for (let i = 0; i < count; i++) await act(frame); };

let workspace;
let controls;
let instance;
let reactRoot;

beforeEach(() => {
  workspace = document.createElement('div');
  workspace.id = 'workspace';
  workspace.innerHTML = `<div class="screen-query-row"></div><div data-content></div>`;
  const dock = document.createElement('div');
  dock.innerHTML = QueryBar();
  document.body.append(dock, workspace);
  controls = dock.firstElementChild;
  instance = setupQueryControls({ onChange: () => undefined, workspace, controls, tooltip: null });
  reactRoot = createRoot(workspace.querySelector('[data-content]'));
});

afterEach(() => {
  act(() => reactRoot.unmount());
  instance.dispose();
  document.body.replaceChildren();
});

function countMutations(target) {
  const seen = [];
  const observer = new MutationObserver(records => seen.push(...records));
  observer.observe(target, { subtree: true, childList: true, attributes: true, characterData: true });
  return () => {
    seen.push(...observer.takeRecords());
    observer.disconnect();
    return seen.length;
  };
}

it('가만히 둔 화면에서는 도구 줄이 다시 돌지 않는다', async () => {
  instance.setScreen('add-tab/alerts', codes, undefined, new URLSearchParams());
  instance.renderTags();
  await frames(2);
  const stop = countMutations(document.body);
  await frames(6);
  expect(stop()).toBe(0);
});

it('같은 값으로 다시 맞춰도 도구 줄 글자와 숨김을 다시 쓰지 않는다', async () => {
  instance.setScreen('add-tab/alerts', codes, undefined, new URLSearchParams());
  instance.renderTags();
  await frames(1);
  const stop = countMutations(controls);
  instance.refresh();
  instance.refresh();
  expect(stop()).toBe(0);
});

it('대시보드 정렬 자리가 생기면 정렬 버튼이 그리로 옮겨 가고, 사라지면 제자리로 돌아온다', async () => {
  const sortControl = controls.querySelector('[data-query-tool="sort"]').closest('.query-control');
  const home = sortControl.parentElement;
  instance.setScreen('dashboard/all', codes, { rows: undefined, dashboard: true });
  instance.renderTags();
  await frames(1);
  // 자리가 아직 없으면 대시보드 정렬 버튼은 숨겨 둔다.
  expect(controls.querySelector('[data-query-tool="sort"]').hidden).toBe(true);

  await act(async () => reactRoot.render(<DashboardSortHost />));
  await frames(2);
  const host = workspace.querySelector('[data-dashboard-sort-host]');
  expect(sortControl.parentElement).toBe(host);
  expect(sortControl.querySelector('[data-query-tool="sort"]').hidden).toBe(false);

  await act(async () => reactRoot.render(null));
  await frames(2);
  expect(sortControl.parentElement).toBe(home);
  expect(sortControl.querySelector('[data-query-tool="sort"]').hidden).toBe(true);
});

function SortableTable({ rows }) {
  const sorting = useTableSort(rows, 'signal-test');
  return <WorkflowTable label="시험 표" title="시험 표">
    <TableHeader><TableRow>
      <SortableTableHead sorting={sorting} column="code" value={row => row.code}>ID</SortableTableHead>
    </TableRow></TableHeader>
    <TableBody>{sorting.rows.map(row => <TableRow key={row.code}><TableCell>{row.code}</TableCell></TableRow>)}</TableBody>
  </WorkflowTable>;
}

it('표 열 정렬을 바꾸면 조건 태그가 따라오고, 정렬을 풀면 태그도 빠진다', async () => {
  instance.setScreen('add-tab/alerts-table', codes, undefined, new URLSearchParams());
  await act(async () => reactRoot.render(<SortableTable rows={codes.map(code => ({ code }))} />));
  instance.renderTags();
  await frames(2);
  const tags = () => workspace.querySelector('.query-condition-tags')?.textContent ?? '';
  expect(tags()).not.toContain('정렬');

  const button = () => workspace.querySelector('[data-sort-column="code"] .table-sort-button');
  await act(async () => button().click());
  await frames(2);
  expect(tags()).toContain('정렬 · ID · 오름차순');

  await act(async () => button().click());
  await frames(2);
  expect(tags()).toContain('정렬 · ID · 내림차순');

  await act(async () => button().click());
  await frames(2);
  expect(tags()).not.toContain('정렬');

  // 정렬을 바꾼 뒤에도 가만히 두면 다시 돌지 않는다.
  const stop = countMutations(document.body);
  await frames(6);
  expect(stop()).toBe(0);
});
