import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { VerdictTag } from './semantic-tags';

it('사람 판정이 없으면 판정 전, 판정 없이 종결된 사유가 있으면 그 사유를 보인다', () => {
  const { rerender } = render(<VerdictTag verdict="unjudged" />);
  expect(screen.getByText('판정 전')).toBeInTheDocument();

  rerender(<VerdictTag verdict="unjudged" closure="scopeCleared" />);
  expect(screen.getByText('조사 범위 없음')).toBeInTheDocument();
  expect(screen.queryByText('판정 전')).toBeNull();

  rerender(<VerdictTag verdict="unjudged" closure="dissolved" />);
  expect(screen.getByText('Episode 해체')).toBeInTheDocument();

  // 판정이 있으면 종결 사유보다 판정이 먼저다.
  rerender(<VerdictTag verdict="normal" closure="dissolved" />);
  expect(screen.getByText('정상')).toBeInTheDocument();
});
