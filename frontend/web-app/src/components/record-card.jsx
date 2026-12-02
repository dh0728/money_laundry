import React from 'react';
import BorderGlow from './react-bits/BorderGlow';
import './record-card.css';

export function recordCardSurface(verdict, interactive = false) {
  return { 'data-glow-surface': '', 'data-verdict': verdict, 'data-card-interactive': interactive ? '' : undefined };
}

export function activateRecordCard(event, activate) {
  const { target, currentTarget } = event;
  if (event.defaultPrevented || event.button !== 0 ||
      target.closest('button, input, a, label, select, textarea, [role="button"], [role="checkbox"], [contenteditable="true"]')) return;
  const selection = currentTarget.ownerDocument.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(currentTarget, true)) return;
  activate();
}

function openRecordCard(event) {
  const button = event.currentTarget.querySelector('.card-header-main[data-work-code]');
  if (button) activateRecordCard(event, () => button.click());
}

// 누르는 카드는 둘이다. opensRecord면 어디를 눌러도 상세를 열고, onToggle을 주면 어디를 눌러도 선택을 바꾼다(코드 링크·버튼·체크박스는 제 동작을 한다).
export function RecordCard({ label, className, verdict, selected, opensRecord = false, onToggle, drag, children }) {
  const press = opensRecord ? openRecordCard : onToggle ? event => activateRecordCard(event, onToggle) : undefined;
  return <BorderGlow className={className} articleProps={{
    ...recordCardSurface(verdict, Boolean(press)),
    'aria-label': label,
    'data-selected': selected || undefined,
    'data-card-press': !opensRecord && onToggle ? 'select' : undefined,
    onClick: press,
    draggable: drag ? true : undefined,
    onDragStart: drag?.onDragStart,
    onDragEnd: drag?.onDragEnd,
  }}>
    {children}
  </BorderGlow>;
}
