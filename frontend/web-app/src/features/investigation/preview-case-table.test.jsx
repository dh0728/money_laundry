import React from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { TransactionEvidenceTable } from './preview-case-table';

const record = (serial, from, to) => ({
  code: `T-261111-${String(serial).padStart(8, '0')}`, timestamp: '2026-11-11 09:00', from, to, amount: 100, currency: 'USD',
  method: 'ACH', status: '처리 전', verdict: 'unjudged', score: 80,
});

it('분석 표의 소유주 칸에 소유주 이름과 유형을 함께 보인다', () => {
  render(<TransactionEvidenceTable title="근거 거래" analysis transactions={[
    record(1, { owner: '가#00001', code: '1-0001', ownerType: 'Corporation' }, { owner: '나#00002', code: '2-0001', ownerType: 'Country' }),
    record(2, { owner: '다#00003', code: '3-0001', ownerType: null }, { owner: '가#00001', code: '1-0001', ownerType: 'Corporation' }),
  ]} />);
  expect(screen.getAllByTitle('소유주 유형 · Corporation')).toHaveLength(2);
  expect(screen.getByTitle('소유주 유형 · Country')).toHaveTextContent('기타 · Country');
  expect(screen.getByText('유형 없음')).toBeTruthy();
  expect(screen.getAllByText('가#00001')).toHaveLength(2);
  expect(screen.getByText('다#00003')).toBeTruthy();
});

it('유형을 싣지 않는 거래에는 태그를 그리지 않는다', () => {
  render(<TransactionEvidenceTable title="근거 거래" analysis transactions={[
    record(1, { owner: '소유주-001', code: 'ACC-1001' }, { owner: '소유주-002', code: 'ACC-1002' }),
  ]} />);
  expect(screen.getByText('소유주-001')).toBeTruthy();
  expect(screen.queryByTitle(/^소유주 유형/)).toBeNull();
  expect(screen.queryByText('유형 없음')).toBeNull();
});
