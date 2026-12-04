import React, { Children, cloneElement, isValidElement, useState } from 'react';
import { Activity, ArrowDown, ArrowDownLeft, ArrowUp, ArrowUpDown, ArrowUpRight, ArrowLeftRight, Banknote, Bell, CalendarDays, CalendarRange,
  ChevronRight, CircleGauge, ClipboardCheck, Clock, CreditCard, FileStack, FileText, Fingerprint, Hash, Landmark, Layers,
  ListChecks, Network, Scale, Settings2, Tag, Target, Timer, UserRound, WalletCards } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRowHead } from '@/components/ui/table';
import { ActionButton } from './primary-button';
import SpringCheck from './react-bits/SpringCheck';
import { activateRecordCard } from './record-card';
import { CountTag } from './semantic-tags';
import { useQueryToolsNotice } from './query-tools-signal';
import './table-frame.css';

// 표도 카드처럼 행 아무 데나 누르면 첫 칸(행 머리)의 기록 링크를 연다. 체크박스·버튼·링크와 글자 선택은 그대로 둔다.
function openRecordRow(event) {
  const link = event.currentTarget.querySelector('[data-slot="table-row-head"] [data-tag="link"]');
  if (link) activateRecordCard(event, () => link.click());
}

export const recordRowProps = { 'data-opens-record': '', onClick: openRecordRow };

const textOrder = new Intl.Collator(['ko', 'en'], { numeric: true, sensitivity: 'base' });
const compareValues = (a, b) => typeof a === 'number' && typeof b === 'number' ? a - b : textOrder.compare(a, b);
const savedSorts = new Map();
const savedSelections = new Map();
const sortFields = new WeakMap();
const columnIcons = {
  ID: Fingerprint, transaction: ArrowLeftRight, '거래': ArrowLeftRight, '거래 ID': ArrowLeftRight,
  rule: Scale, Alert: Bell, Episode: FileStack, judgment: ClipboardCheck, target: Target, version: Layers,
  account: Landmark, '계좌': Landmark, '상대 계좌': Landmark, '계좌 흐름': Network,
  date: CalendarDays, '거래 기간': CalendarRange, '기간 · KST': CalendarRange, '일자': CalendarDays,
  '거래 시각': Clock, '원본 거래 시각': Clock, '시각': Clock, '경과일': Timer,
  from: ArrowUpRight, '송금 계좌': ArrowUpRight, '송금 은행 · 계좌': ArrowUpRight,
  to: ArrowDownLeft, '수취 계좌': ArrowDownLeft, '수취 은행 · 계좌': ArrowDownLeft, '방향': ArrowLeftRight,
  incoming: WalletCards, outgoing: WalletCards, incomingCount: Hash, outgoingCount: Hash, net: Banknote, amount: Banknote, '금액': Banknote,
  '거래 금액': Banknote, '지급 금액': Banknote, '수취 금액': Banknote, '결제 수단': CreditCard,
  score: CircleGauge, '모델 점수': CircleGauge, '모델 점수·사람 판정': CircleGauge, '조사 신호': Activity,
  owner: UserRound, author: UserRound, '송금 소유주': UserRound, '수취 소유주': UserRound, '담당자': UserRound, '담당': UserRound,
  status: ListChecks, '조사 상태': ListChecks, '처리 상태': ListChecks, '업무 상태': ListChecks,
  verdict: ClipboardCheck, '판정': ClipboardCheck,
  pattern: Network, '패턴': Network, kind: Layers, group: Layers, name: FileText, value: Settings2,
  '거래 건수': Hash, '연관 후보': Network, 'Alert 건수': Bell, '거래가 겹치는 Alert 수': Bell,
  '관련 계좌': Landmark, '관련 계좌 수': Landmark, '원본 라벨': Tag, '소유주 유형': Tag, '상대 유형': Tag,
};

export function TableFieldLabel({ column, children }) {
  const FieldIcon = columnIcons[column] ?? FileText;
  return <span className="table-field-label"><FieldIcon className="icon" aria-hidden="true" />{children}</span>;
}

export function tableSortFields(frame) {
  return Array.from(frame?.querySelectorAll('[data-sort-column]') ?? [], node => sortFields.get(node)).filter(Boolean);
}

export function currencyColumn(readAmounts) {
  return {
    value: row => {
      const amounts = readAmounts(row);
      return Object.keys(amounts).length ? amounts : null;
    },
    groupBy: amounts => Object.keys(amounts).sort().join(' '),
    compare: (a, b) => Object.keys(a).sort().reduce((result, unit) => result || a[unit] - b[unit], 0),
    description: '통화 조합을 묶은 뒤 같은 조합 안에서 통화 코드 순으로 금액을 비교합니다.',
  };
}

function sortRows(rows, active) {
  return active ? rows.toSorted((a, b) => {
    const left = active.value(a);
    const right = active.value(b);
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    const group = active.groupBy ? textOrder.compare(active.groupBy(left), active.groupBy(right)) : 0;
    return group || active.direction * active.compare(left, right);
  }) : rows;
}

export const sortSavedTableRows = (rows, scope) => sortRows(rows, savedSorts.get(scope));
// 표 밖(예: 화면 아래 버튼)에서 그 표에 체크한 행을 읽는다.
export const savedTableSelection = scope => [...(savedSelections.get(scope) ?? [])];

export function useTableSort(rows, scope) {
  const [active, setActive] = useState(() => savedSorts.get(scope) ?? null);
  function select(column, options, direction) {
    const next = direction ? { column, direction, ...options } : null;
    if (scope) {
      if (next) savedSorts.set(scope, next);
      else savedSorts.delete(scope);
    }
    setActive(next);
  }
  return { rows: sortRows(rows, active), active, select };
}

export function SortableTableHead({ sorting, column, value, children, label = children, compare = compareValues,
  groupBy, description, className }) {
  const direction = sorting.active?.column === column ? sorting.active.direction : 0;
  // 조회 도구가 이 열의 정렬을 조건 태그로 보이므로, 정렬이 바뀌거나 열이 생기고 사라질 때 알린다.
  useQueryToolsNotice(direction);
  const current = direction === 1 ? 'ascending' : direction === -1 ? 'descending' : undefined;
  const next = direction === 1 ? '내림차순' : direction === -1 ? '기본 순서' : '오름차순';
  const SortIcon = direction === 1 ? ArrowUp : direction === -1 ? ArrowDown : ArrowUpDown;
  const select = direction => sorting.select(column, { value, compare, groupBy }, direction);
  return <TableHead scope="col" className={className} aria-sort={current} data-sort-column={column}
    ref={node => { if (node) sortFields.set(node, { column, label, direction, select }); }}>
    <ActionButton className="table-sort-button" title={description} aria-label={`${label} · ${next} 정렬`}
      onClick={() => select(direction === 1 ? -1 : direction === -1 ? 0 : 1)}>
      <TableFieldLabel column={column}>{children}</TableFieldLabel>
      <SortIcon className="icon table-sort-glyph" aria-hidden="true" />
    </ActionButton>
  </TableHead>;
}

/** 표 제목 옆 개수 태그: 보이는 수 / 전체 수, 선택이 있으면 선택 수 태그를 덧붙인다. */
export function tableCount(count, total = count, unit = '건', selected = 0) {
  return <><CountTag count={count} total={total} unit={unit} />
    {selected > 0 && <CountTag label="선택" count={selected} unit={unit} />}</>;
}

export function useTableSelection(rows, scope, linkedSelection, control) {
  const [selected, setSelected] = useState(() => savedSelections.get(scope) ?? new Set());
  const [overrides, setOverrides] = useState();
  const excluded = overrides?.source === linkedSelection ? overrides?.excluded : undefined;
  const has = code => (control?.selected ?? selected).has(code) || Boolean(linkedSelection?.has(code) && !excluded?.has(code));
  const codes = rows.map(row => row.code);
  const selectedCount = codes.filter(has).length;
  function change(keys, checked) {
    if (control) {
      control.change(keys, checked);
      return;
    }
    const next = new Set(selected);
    for (const code of keys) {
      if (checked) next.add(code);
      else next.delete(code);
    }
    if (scope) savedSelections.set(scope, next);
    setSelected(next);
    if (keys.some(code => linkedSelection?.has(code))) {
      const nextExcluded = new Set(excluded);
      for (const code of keys) {
        if (!linkedSelection.has(code)) continue;
        if (checked) nextExcluded.delete(code);
        else nextExcluded.add(code);
      }
      setOverrides({ source: linkedSelection, excluded: nextExcluded });
    }
  }
  return {
    codes, selectedCount, rowCount: codes.length,
    has,
    toggleRow: (code, checked) => change([code], checked),
    toggleVisible: checked => change(codes, checked),
  };
}

function TableSelectionCheck({ label, checked, mixed, onChange, disabled }) {
  return <SpringCheck className="aml-density-check" label={null} ariaLabel={label} checked={checked} mixed={mixed}
    onChange={onChange} disabled={disabled} color="var(--text)" fillColor="transparent"
    checkColor="var(--text)" strike="none" doneOpacity={1} />;
}

function withSelectionColumn(children, selection) {
  const { codes, rowCount, selectedCount, disabled, rowDisabled, has, toggleVisible, toggleRow } = selection;
  const all = rowCount > 0 && selectedCount === rowCount;
  return Children.map(children, section => {
    if (!isValidElement(section)) return section;
    const head = section.type === TableHeader;
    if (!head && section.type !== TableBody) return section;
    return cloneElement(section, {}, Children.map(section.props.children, (row, index) => {
      if (!isValidElement(row)) return row;
      const cells = Children.toArray(row.props.children);
      const code = codes[index];
      if (head) {
        const cell = <TableHead key="selection" scope="col" className="table-selection-cell" aria-label="행 선택">
          <TableSelectionCheck label="표시된 행 전체 선택" checked={all} mixed={!all && selectedCount > 0}
            onChange={toggleVisible} disabled={disabled || rowCount === 0} />
        </TableHead>;
        return cloneElement(row, {}, [cell, ...cells]);
      }
      if (code === undefined && cells.length === 1 && cells[0].props?.colSpan) {
        return cloneElement(row, {}, cloneElement(cells[0], { colSpan: Number(cells[0].props.colSpan) + 1 }));
      }
      const cell = <TableCell key="selection" className="table-selection-cell">
        {code !== undefined && <TableSelectionCheck label={`${code} 선택`} checked={has(code)}
          onChange={checked => toggleRow(code, checked)} disabled={disabled || Boolean(rowDisabled?.(code))} />}
      </TableCell>;
      return cloneElement(row, {}, [cell, ...cells]);
    }));
  });
}

export function WorkflowQueryHeading({ title, summary, tools = true }) {
  if (!title && !summary && !tools) return null;
  return <QueryHeading title={title} summary={summary} tools={tools} />;
}

// 조회 도구는 제목 줄의 조건 태그 자리(data-table-query)와 도구 자리(data-table-tools)를 찾아 쓴다.
// 제목 줄이 생기거나 사라지거나 도구 자리 유무가 바뀌면 조회 도구에 알린다.
function QueryHeading({ title, summary, tools }) {
  useQueryToolsNotice(tools === true ? 'slot' : tools ? 'own' : 'none');
  return <header className="data-table-heading">
    {title && <h2>{title}</h2>}
    {summary && <span className="data-table-summary" aria-live="polite" title={typeof summary === 'string' ? summary : undefined}>{summary}</span>}
    <div className="table-query-slot" data-table-query />
    {tools && <div className="data-table-tools" data-table-tools={tools === true ? '' : undefined} hidden={tools === true}>
      {tools === true ? null : tools}
    </div>}
  </header>;
}

export function WorkflowTable({ label, title = label, summary = undefined, className = '', tableClassName = 'workflow-data-table',
  tools = true, selection = undefined, compact = undefined, hierarchy = undefined, scrollRef = undefined, scrollbarGutter = 'stable',
  cellAlignment = undefined, invertSelectedControls = undefined, fill = false, children }) {
  return <div className="data-table-frame" data-panel-fill={fill || undefined} data-hierarchy={hierarchy || undefined}
    data-cell-alignment={cellAlignment} data-invert-selected-controls={invertSelectedControls || undefined}>
    <WorkflowQueryHeading title={title} summary={summary} tools={tools} />
    <div className="data-table-content">
      <div ref={scrollRef} className={`data-table-scroll ${className}`} data-compact={compact || undefined}
        data-scrollbar-gutter={scrollbarGutter === 'auto' ? 'auto' : undefined}
        role="region" aria-label={`${label} 스크롤`} tabIndex={0}>
        <Table className={tableClassName} aria-label={label}>{selection ? withSelectionColumn(children, selection) : children}</Table>
      </div>
    </div>
  </div>;
}

/** @param {{ label?: string, children: import('react').ReactNode }} props */
export function AccessibleChartTable({ label, children }) {
  return <Table containerClassName="visually-hidden" aria-label={label}>{children}</Table>;
}

export function TableBranchToggle({ label, expanded, onClick, children }) {
  return <ActionButton className="table-branch-toggle" aria-expanded={expanded} aria-label={label} onClick={onClick}>
    <ChevronRight className="icon" aria-hidden="true" />{children}
  </ActionButton>;
}

export function TableRecordCell({ action, children }) {
  return <TableRowHead><div className="table-record-cell">{action}{children}</div></TableRowHead>;
}
