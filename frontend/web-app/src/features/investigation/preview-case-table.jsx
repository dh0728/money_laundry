import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { CaseDataTable, RecordIdCell } from './case-table-components';
import { FooterPagination } from '../../components/footer-pagination';
import { ModelScoreTag, OwnerTypeTag, ReviewStatusTag, reviewStatusLabel, TransactionRoleTag, VerdictTag, verdictLabels } from '../../components/semantic-tags';
import { isContextTransaction, transactionRoleLabel } from './case-graph-scope';
import { ownerTypeLabel } from './owner-type';
import { currencyColumn, SortableTableHead, tableCount,
  recordRowProps, useTableSelection, useTableSort } from '../../components/workflow-table';
import { csvDownloadEntry, dateFromCode, inDateRange, TableQueryTools } from '../../components/query-controls';
import { Box, Text } from '@/components/layout-primitives';

const columns = [
  { name: '거래', value: row => row.code },
  { name: '시각', value: row => row.timestamp },
  { name: '송금 계좌', value: row => row.from.code },
  { name: '수취 계좌', value: row => row.to.code },
  { name: '금액', ...currencyColumn(row => ({ [row.currency]: row.amount })) },
  { name: '결제 수단', value: row => row.method },
  { name: '조사 상태', value: row => reviewStatusLabel(row.status) },
];
const formatAmount = new Intl.NumberFormat('ko-KR');
const scoreColumn = { name: '모델 점수', value: row => row.score };

const analysisColumns = [
  columns[0], scoreColumn, columns[1], columns[2],
  { name: '송금 소유주', value: row => row.from.owner ?? null },
  columns[3], { name: '수취 소유주', value: row => row.to.owner ?? null },
  ...columns.slice(4, 6), { name: '판정', value: row => verdictLabels[row.verdict] }, columns[6],
];

// 주변 거래가 섞여 있을 때만 '구분' 칸을 보여 준다.
const roleColumn = { name: '구분', value: row => transactionRoleLabel(row) };

/** 소유주 이름과 유형. 유형을 싣지 않는 출처(Sample 등)에서는 이름만 보인다. */
function OwnerCell({ party }) {
  const name = party.owner || '—';
  if (party.ownerType === undefined) return name;
  return <Box className="semantic-tag-group"><Text as="span">{name}</Text><OwnerTypeTag type={party.ownerType} /></Box>;
}

export function TransactionEvidenceTable({ title, transactions = [], showScore = false, analysis = false,
  linkedSelection, selectionControl, highlightedCodes, pageSize, activeCodes }) {
  const scoresVisible = showScore || analysis;
  const rolesVisible = transactions.some(isContextTransaction);
  const baseHeaders = analysis ? analysisColumns : scoresVisible ? [columns[0], scoreColumn, ...columns.slice(1)] : columns;
  const headers = rolesVisible ? [baseHeaders[0], roleColumn, ...baseHeaders.slice(1)] : baseHeaders;
  const [method, setMethod] = useState('all');
  const [range, setRange] = useState();
  const methods = [...new Set(transactions.map(row => row.method))];
  const activeMethod = methods.includes(method) ? method : 'all';
  const sorting = useTableSort(transactions.filter(row => (activeMethod === 'all' || row.method === activeMethod)
    && inDateRange(dateFromCode(row.code), range)));
  const selection = useTableSelection(sorting.rows, undefined, linkedSelection, selectionControl);
  // pageSize를 주면 정렬·조건을 거친 결과를 그만큼씩 나눠 보인다. 정렬이나 조건을 바꾸면 첫 쪽으로 돌아간다.
  const paged = pageSize > 0;
  const pageKey = [sorting.active?.column, sorting.active?.direction, activeMethod, range?.from?.getTime(), range?.to?.getTime()].join(':');
  const [paging, setPaging] = useState({ key: pageKey, page: 0 });
  const pageCount = paged ? Math.max(1, Math.ceil(sorting.rows.length / pageSize)) : 1;
  const page = Math.min(paging.key === pageKey ? paging.page : 0, pageCount - 1);
  const shownRows = paged ? sorting.rows.slice(page * pageSize, (page + 1) * pageSize) : sorting.rows;
  const lastCode = transactions.map(row => row.code).sort().at(-1);
  // 소유주 유형 열은 소유주를 보이는 표(analysis)에서, 유형을 받은 거래가 있을 때만 내려받기에 넣는다.
  const typed = analysis && sorting.rows.some(row => row.from.ownerType !== undefined || row.to.ownerType !== undefined);
  const actions = {
    filter: methods.length > 1 ? { label: '결제 수단', value: activeMethod, onChange: setMethod,
      options: ['전체', ...methods].map((label, index) => ({ label, value: index ? label : 'all' })) } : undefined,
    period: lastCode ? { asOf: dateFromCode(lastCode), range, onChange: setRange } : undefined,
    entries: sorting.rows.length ? [csvDownloadEntry('표시 중인 근거 거래', 'evidence-transactions', [
      '거래', ...(rolesVisible ? ['구분'] : []), ...(scoresVisible ? ['모델 점수'] : []), '시각', '송금 계좌', ...(analysis ? ['송금 소유주'] : []),
      ...(typed ? ['송금 소유주 유형'] : []), '수취 계좌', ...(analysis ? ['수취 소유주'] : []), ...(typed ? ['수취 소유주 유형'] : []),
      '금액', '통화', '결제 수단', '판정', '조사 상태',
    ], sorting.rows.map(row => [
      row.code, ...(rolesVisible ? [transactionRoleLabel(row)] : []), ...(scoresVisible ? [row.score ?? ''] : []), row.timestamp, row.from.code, ...(analysis ? [row.from.owner ?? ''] : []),
      ...(typed ? [ownerTypeLabel(row.from.ownerType)] : []),
      row.to.code, ...(analysis ? [row.to.owner ?? ''] : []), ...(typed ? [ownerTypeLabel(row.to.ownerType)] : []),
      row.amount, row.currency, row.method, analysis ? verdictLabels[row.verdict] : row.verdict, reviewStatusLabel(row.status),
    ]))] : [],
  };
  return <Box as="section" className="screen-section screen-table case-evidence-table">
    <CaseDataTable title={title} summary={tableCount(sorting.rows.length, transactions.length, '건', selection.selectedCount)}
      className="screen-table-scroll" selection={selection} tools={lastCode ? <TableQueryTools actions={actions} /> : false}>
      <TableHeader><TableRow>
        {headers.map(({ name, ...options }) => <SortableTableHead key={name} sorting={sorting} column={name} {...options}>
          {name}
        </SortableTableHead>)}
      </TableRow></TableHeader>
      <TableBody>
        {shownRows.map(row => {
          const { code, timestamp, from, to, amount, currency, method, status, verdict, score } = row;
          const context = isContextTransaction(row);
          return <TableRow key={code} data-verdict={verdict} data-selected={selection.has(code) || undefined}
            data-review-role={rolesVisible ? context ? 'context' : 'subject' : undefined}
            data-case-muted={activeCodes && !activeCodes.has(code) || undefined}
            related={highlightedCodes?.has(code)} {...recordRowProps}>
            <RecordIdCell code={code} />
            {rolesVisible && <TableCell><TransactionRoleTag context={context} /></TableCell>}
            {scoresVisible && <TableCell>{Number.isFinite(score)
              ? <ModelScoreTag score={score} /> : '—'}</TableCell>}
            <TableCell><Text as="time" dateTime={timestamp.replace(' ', 'T') + '+09:00'}>{timestamp}</Text></TableCell>
            <TableCell><Text as="code">{from.code}</Text></TableCell>
            {analysis && <TableCell><OwnerCell party={from} /></TableCell>}
            <TableCell><Text as="code">{to.code}</Text></TableCell>
            {analysis && <TableCell><OwnerCell party={to} /></TableCell>}
            <TableCell numeric>{formatAmount.format(amount)} {currency}</TableCell>
            <TableCell>{method}</TableCell>
            {analysis ? <>
              <TableCell><VerdictTag verdict={verdict} /></TableCell>
              <TableCell><ReviewStatusTag status={status} /></TableCell>
            </> : <TableCell><Box className="semantic-tag-group">
              <VerdictTag verdict={verdict} /><ReviewStatusTag status={status} />
            </Box></TableCell>}
          </TableRow>;
        })}
        {!sorting.rows.length && <TableRow><TableCell colSpan={headers.length}>
          {transactions.length ? '조회 조건과 일치하는 거래가 없습니다.' : '연결된 거래가 없습니다.'}
        </TableCell></TableRow>}
      </TableBody>
    </CaseDataTable>
    {paged && <FooterPagination compact label={`${title} 페이지 이동`} page={page} pageCount={pageCount} total={sorting.rows.length}
      onPageChange={next => setPaging({ key: pageKey, page: next })} />}
  </Box>;
}

export function mountTransactionEvidenceTable(host, transactions) {
  const root = createRoot(host);
  const title = host.dataset.caseEvidence;
  const update = (rows, linkedSelection) => root.render(<TransactionEvidenceTable title={title} transactions={rows}
    linkedSelection={linkedSelection} />);
  update(transactions);
  return { update, unmount: () => root.unmount() };
}
