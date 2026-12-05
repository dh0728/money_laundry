import React from 'react';
import './layout-primitives.css';

// 화면 파일은 맨 태그 대신 이 배치·글자 부품을 쓴다(component/raw-element).
// Box·Text·Heading은 className·속성을 그대로 넘겨 같은 DOM을 그린다(겉모습은 화면 CSS가 정한다).
// Stack·Grid는 배치를 부품이 정한다. 간격은 space 토큰 숫자만 받는다.
const space = gap => (gap === undefined ? undefined : `var(--aml-space-${gap})`);
/** @typedef {import('react').AllHTMLAttributes<HTMLElement> & import('react').RefAttributes<any> & { as?: import('react').ElementType } & Record<string, any>} PrimitiveProps */

/** 배치 없는 상자(div·section·ul·li·dl·label 등). @param {PrimitiveProps} props */
export function Box({ as: Tag = 'div', ...props }) {
  return <Tag {...props} />;
}

/** @param {PrimitiveProps} props */
export function Stack({ as: Tag = 'div', direction = 'column', gap = 8, align, justify, wrap = false, className = '', ...props }) {
  return <Tag {...props} className={`aml-stack ${className}`.trim()} data-direction={direction} data-wrap={wrap || undefined}
    style={{ '--stack-gap': space(gap), '--stack-align': align, '--stack-justify': justify }} />;
}

/** @param {PrimitiveProps} props */
export function Grid({ as: Tag = 'div', columns = 2, min, gap = 8, className = '', ...props }) {
  const template = min ? `repeat(auto-fit, minmax(min(100%, ${min}), 1fr))` : `repeat(${columns}, minmax(0, 1fr))`;
  return <Tag {...props} className={`aml-grid ${className}`.trim()}
    style={{ '--grid-columns': template, '--grid-gap': space(gap) }} />;
}

/** 글자(p·span·strong·code·time 등). tone을 주면 공용 글자색을 쓴다. @param {PrimitiveProps} props */
export function Text({ as: Tag = 'p', tone, className, ...props }) {
  const toned = tone ? `aml-text ${className ?? ''}`.trim() : className;
  return <Tag {...props} className={toned} data-tone={tone} />;
}

/** 짧은 항목 여러 개를 가운뎃점 없이 간격으로 나눈다. 빈 항목(null·false·'')은 건너뛴다. @param {PrimitiveProps & { items: import('react').ReactNode[] }} props */
export function TextParts({ items, className = '', ...props }) {
  const shown = items.filter(item => item != null && item !== false && item !== '');
  return <span {...props} className={`aml-text-parts ${className}`.trim()}>
    {shown.map((item, index) => <span key={index}>{item}</span>)}
  </span>;
}

export function LineBreak() {
  return <br />;
}

/** 제목(h1~h6). @param {PrimitiveProps} props */
export function Heading({ level = 2, ...props }) {
  const Tag = `h${Math.min(6, Math.max(1, level))}`;
  return <Tag {...props} />;
}

export function TextLink({ href, ...props }) {
  return <a href={href} {...props} />;
}

export function Divider() {
  return <hr className="divider" />;
}

export function EmbeddedPage({ src, title, className }) {
  return <iframe className={className} src={src} loading="lazy" title={title} />;
}
