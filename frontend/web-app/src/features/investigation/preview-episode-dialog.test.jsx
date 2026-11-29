import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import { PreviewEpisodeDialog } from './preview-episode-dialog';

vi.mock('./episode-bundle-graph', () => ({
  default: ({ rows }) => <p data-testid="bundle-graph">{rows.map(row => row.code).join(',')}</p>,
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close() { this.open = false; };
});

const tx = (code, from, to) => ({ code, from: { code: from }, to: { code: to } });
const alert = (code, related, extra = {}) => ({
  code, kind: 'Alert', assigned: true, open: true, verdict: 'unjudged', episodeCode: '', status: '처리 중',
  pattern: 'FAN-OUT 80%', score: 70, elapsed: 2, amountByCurrency: { USD: 100 }, related, ...extra,
});
const cases = [
  alert('A-260901-000001', [tx('T-1', 'a', 'b')]),
  alert('A-260901-000002', [tx('T-2', 'b', 'c')], { pattern: 'CYCLE 100%' }),
  alert('A-260901-000003', [tx('T-3', 'x', 'y')]),
  alert('A-260901-000004', [tx('T-4', 'a', 'q')], { assigned: false }),
];

function rowOf(table, code) {
  return within(table).getByRole('rowheader', { name: new RegExp(code) }).closest('tr');
}

function checkbox(code) {
  return screen.getByRole('checkbox', { name: `${code} 선택` });
}

it('목록에서 열면 표에서 체크한 행을 미리 고르고, 이어진 Alert를 연결 지표와 함께 보여 준다', async () => {
  render(<PreviewEpisodeDialog cases={cases} save={vi.fn()} onClose={vi.fn()}
    initialCodes={['A-260901-000001', 'A-260901-000004']} />);
  const dialog = screen.getByRole('dialog', { name: 'Episode로 묶기' });
  const table = within(dialog).getByRole('table', { name: '묶을 Alert' });

  expect(within(dialog).getByRole('radio', { name: '새 Episode' })).toHaveAttribute('aria-checked', 'true');
  expect(checkbox('A-260901-000001')).toHaveAttribute('aria-checked', 'true');
  expect(dialog).toHaveTextContent('묶기 불가A-260901-000004다른 담당자');
  for (const name of ['공유 거래', '공유 계좌', '거리', '직접 송금', '같은 패턴']) {
    expect(within(table).getByRole('columnheader', { name: new RegExp(name) })).toBeInTheDocument();
  }
  // 다른 담당자 Alert도 고를 수 있다(연결 확인과 요청용). 고르면 묶기 불가로 보이고, 빼면 사라진다.
  // 이어지지 않은 A-3은 '연결된 것만'에서 숨는다.
  expect(checkbox('A-260901-000004')).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(checkbox('A-260901-000004'));
  expect(dialog).not.toHaveTextContent('묶기 불가');
  expect(screen.queryByRole('checkbox', { name: 'A-260901-000003 선택' })).toBeNull();
  expect(within(rowOf(table, 'A-260901-000002')).getByText('0홉')).toBeInTheDocument();
  expect(within(dialog).getByLabelText('변경 사유')).toBeInTheDocument();
  expect(dialog).toHaveTextContent('2건 이상 선택');
  expect(dialog).not.toHaveTextContent('·');

  fireEvent.click(checkbox('A-260901-000002'));
  expect(within(dialog).getByLabelText('생성 예정')).toBeInTheDocument();
  expect(dialog).toHaveTextContent('공유 계좌 1개공유 거래 0건');
  expect(await screen.findByTestId('bundle-graph')).toHaveTextContent('A-260901-000001,A-260901-000002');

  fireEvent.click(within(dialog).getByRole('checkbox', { name: '연결된 것만' }));
  fireEvent.click(checkbox('A-260901-000003'));
  expect(dialog).toHaveTextContent('A-260901-000003 연결 없음');

  const confirm = within(dialog).getByRole('button', { name: '내용 확인' });
  expect(confirm).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('변경 사유'), { target: { value: '같은 계좌 흐름' } });
  expect(confirm).toBeEnabled();
});

it('표 찾기 칸은 ID·패턴으로 행을 좁히고 고른 행은 유지한다', () => {
  render(<PreviewEpisodeDialog cases={cases} save={vi.fn()} onClose={vi.fn()} initialCodes={['A-260901-000001']} />);
  fireEvent.change(screen.getByRole('searchbox', { name: 'ID 또는 패턴 검색' }), { target: { value: 'cycle' } });
  expect(screen.getByRole('checkbox', { name: 'A-260901-000002 선택' })).toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: 'A-260901-000001 선택' })).toBeNull();
  expect(screen.getByLabelText('고른 Alert')).toHaveTextContent('A-260901-000001');
});

it('Alert 상세에서 열면 지금 Alert를 기준으로 고정하고 이어진 Alert만 기본으로 보여 준다', () => {
  render(<PreviewEpisodeDialog cases={cases} row={cases[0]} save={vi.fn()} onClose={vi.fn()} />);
  expect(screen.getByRole('checkbox', { name: 'A-260901-000002 선택' })).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'A-260901-000004 선택' })).toBeEnabled();
  expect(screen.queryByRole('checkbox', { name: 'A-260901-000003 선택' })).toBeNull();
  expect(screen.getByLabelText('고른 Alert')).toHaveTextContent('A-260901-000001기준');
});

it('묶을 수 없는 Alert를 고르면 저장은 막고, 고른 Alert 전부로 관리자에게 요청을 보낸다', () => {
  const onRelationRequest = vi.fn();
  render(<PreviewEpisodeDialog cases={cases} row={cases[0]} save={vi.fn()} onClose={vi.fn()} onRelationRequest={onRelationRequest} />);
  const dialog = screen.getByRole('dialog', { name: 'Episode로 묶기' });
  fireEvent.click(checkbox('A-260901-000004'));
  fireEvent.change(within(dialog).getByLabelText('변경 사유'), { target: { value: '같은 계좌' } });
  expect(dialog).toHaveTextContent('묶기 불가A-260901-000004다른 담당자');
  expect(within(dialog).getByRole('button', { name: '내용 확인' })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('button', { name: '관리자에게 요청 보내기' }));
  expect(onRelationRequest).toHaveBeenCalledWith('같은 계좌', expect.any(Function), ['A-260901-000001', 'A-260901-000004']);
});

it('지금 Alert가 묶을 수 없거나 이어진 Alert가 없어도 후보가 비지 않는다', () => {
  render(<PreviewEpisodeDialog cases={cases} row={cases[3]} save={vi.fn()} onClose={vi.fn()} />);
  // 다른 담당자 Alert에서 열어도 그 Alert를 기준으로 연결을 잰다.
  expect(checkbox('A-260901-000001')).toBeInTheDocument();
  cleanupAndRender(cases[2]);
  // 이어진 Alert가 없으면 안내 태그와 함께 전부 보여 준다.
  expect(screen.getByText('연결 없음, 전체 표시')).toBeInTheDocument();
  for (const code of ['A-260901-000001', 'A-260901-000002', 'A-260901-000004']) expect(checkbox(code)).toBeInTheDocument();
});

function cleanupAndRender(row) {
  cleanup();
  render(<PreviewEpisodeDialog cases={cases} row={row} save={vi.fn()} onClose={vi.fn()} />);
}