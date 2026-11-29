import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { ActionButton } from './primary-button';
import { Input } from './ui/input';
import './footer-pagination.css';

const integer = new Intl.NumberFormat('ko-KR');

// 넘김 버튼은 글자나 화살표만으로 뜻이 보여서 툴팁을 달지 않는다. 화면 읽기 프로그램용 이름(aria-label)만 둔다.
function PaginationButton({ icon: Icon, label, text, disabled, onClick }) {
  return <ActionButton className={text ? 'footer-pagination-text-button' : 'icon-button'}
    shape={text ? 'corner' : 'circle'} surface={text ? 'ghost' : 'floating'}
    aria-label={text ? undefined : label} disabled={disabled} onClick={onClick}>
    {text ?? <Icon className="icon" aria-hidden="true" />}
  </ActionButton>;
}

// 지금 쪽수 칸. 숫자를 고쳐 Enter를 누르거나 칸을 벗어나면 그 쪽으로 간다. 범위를 넘으면 처음 · 마지막 쪽으로 맞추고, Esc는 되돌린다.
function PageField({ page, pageCount, unit, onPageChange }) {
  const [draft, setDraft] = useState(null);
  const shown = draft ?? String(page + 1);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const value = Number.parseInt(draft, 10);
    if (!Number.isFinite(value)) return;
    const next = Math.min(pageCount, Math.max(1, value)) - 1;
    if (next !== page) onPageChange(next);
  };
  return <span className="footer-pagination-page">
    <Input className="footer-pagination-input" inputMode="numeric" aria-label={`지금 ${unit} 번호`} value={shown}
      onChange={event => setDraft(event.target.value.replace(/\D/g, ''))}
      onFocus={event => event.target.select()}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); commit(); }
        if (event.key === 'Escape' && draft !== null) { event.preventDefault(); event.stopPropagation(); setDraft(null); }
      }} />
    <span aria-hidden="true">/ {integer.format(pageCount)} {unit}</span>
    <span className="visually-hidden" aria-live="polite">{integer.format(page + 1)} / {integer.format(pageCount)} {unit}</span>
  </span>;
}

/** alwaysShow: 목록처럼 1페이지·0건이어도 이동 컨트롤을 비활성 상태로 보여 준다. */
export function FooterPagination({ host, label, page, pageCount: count, total, onPageChange, unit, children, alwaysShow = false, compact = false }) {
  if (count <= 1 && !alwaysShow) return null;
  const pageCount = Math.max(1, count);
  const lastPage = pageCount - 1;
  const atStart = page <= 0;
  const atEnd = page >= lastPage;
  // 넘김 버튼은 마우스 동선이 짧게 한데 붙인다: 쪽수 표시 다음에 처음 · 이전 · 다음 · 마지막.
  const pagination = <nav className="footer-pagination" aria-label={label} data-compact={compact || undefined}>
    {children}
    <span className="footer-pagination-status">
      {Number.isFinite(total) && <span>전체 {integer.format(total)}건</span>}
      <PageField page={page} pageCount={pageCount} unit={unit ?? '페이지'} onPageChange={onPageChange} />
    </span>
    <span className="footer-pagination-buttons">
      {!compact && <PaginationButton icon={ChevronsLeft} label="처음으로 가기" disabled={atStart} onClick={() => onPageChange(0)} />}
      <PaginationButton icon={ChevronLeft} label="이전으로 가기" text={compact ? '이전' : undefined}
        disabled={atStart} onClick={() => onPageChange(page - 1)} />
      <PaginationButton icon={ChevronRight} label="다음으로 가기" text={compact ? '다음' : undefined}
        disabled={atEnd} onClick={() => onPageChange(page + 1)} />
      {!compact && <PaginationButton icon={ChevronsRight} label="마지막으로 가기" disabled={atEnd} onClick={() => onPageChange(lastPage)} />}
    </span>
  </nav>;
  return host ? createPortal(pagination, host) : pagination;
}
