import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import RubberSegment from './RubberSegment';

// 화면 상단의 세부 화면 메뉴가 쓰는 꼴: 끌지 않고(draggable=false), 고르지 않은 항목으로 Tab 이 간다.
const menu = props => render(<RubberSegment aria-label="세부 화면" items={[{ value: 'list', label: '목록' }, { value: 'create', label: '만들기' }]}
  value="create" draggable={false} tabThroughInactiveItems {...props} />);

it('이미 고른 항목을 다시 누르면 고르지 않고 onReselect 로 알린다', () => {
  const onChange = vi.fn();
  const onReselect = vi.fn();
  menu({ onChange, onReselect });
  const chosen = screen.getByRole('radio', { name: '만들기' });
  expect(chosen).toBeChecked();

  // 마우스: 누름(pointerdown) 뒤에 click 이 온다
  fireEvent.pointerDown(chosen, { button: 0 });
  fireEvent.click(chosen, { detail: 1 });
  expect(onReselect).toHaveBeenCalledTimes(1);
  expect(onReselect).toHaveBeenLastCalledWith('create', 1);

  // 키보드(Enter · Space)는 누름 없이 click 만 온다
  fireEvent.click(chosen, { detail: 0 });
  expect(onReselect).toHaveBeenCalledTimes(2);
  expect(onChange).not.toHaveBeenCalled();
});

it('onReselect 를 주지 않으면 이미 고른 항목을 눌러도 아무 일도 없다', () => {
  const onChange = vi.fn();
  menu({ onChange });
  const chosen = screen.getByRole('radio', { name: '만들기' });
  fireEvent.pointerDown(chosen, { button: 0 });
  fireEvent.click(chosen, { detail: 1 });
  expect(onChange).not.toHaveBeenCalled();
  expect(chosen).toBeChecked();
});
