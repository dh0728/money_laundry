import React, { lazy, Suspense, useCallback, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, Ban, Check, TriangleAlert } from 'lucide-react';
import { TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from '@/components/ui/table';
import { DialogFrame } from '../../components/dialog-parts';
import GlideSelect from '../../components/react-bits/GlideSelect';
import { QueryCheck, QueryRadio } from '../../components/query-controls';
import { SearchField } from '../../components/search-field';
import { Callout } from '../../components/Callout';
import { Textarea } from '../../components/ui/textarea';
import { ActionButton, PrimaryButton } from '../../components/primary-button';
import { CountTag, StatusTag } from '../../components/semantic-tags';
import { SortableTableHead, tableCount, useTableSelection, useTableSort, WorkflowTable } from '../../components/workflow-table';
import { caseGroupColor, caseGroupShape, caseShapeClip } from '../graph/graph-case-groups';
import { currentPreviewUser } from '../auth/preview-session-user';
import { EpisodeAlertSummary } from './preview-case-card';
import { bundleConnection, bundleLinkIndex, bundleLinkMetrics, canTransferAlert, compareBundleLinks, nextPreviewEpisodeCode,
  previewEpisodeWillDissolve, transferBlockReason } from './preview-episode-transfer';
import './episode-bundle-dialog.css';
import { Box, Text } from '../../components/layout-primitives';

const EpisodeBundleGraph = lazy(() => import('./episode-bundle-graph'));
const number = new Intl.NumberFormat('ko-KR');
const methodItems = [{ value: 'new', label: '새 Episode' }, { value: 'existing', label: '기존 Episode' }];
const amounts = values => Object.entries(values ?? {});
const amountText = values => amounts(values).map(([currency, amount]) => `${number.format(amount)} ${currency}`);
const linkColumns = [
  { name: 'ID', value: row => row.code },
  { name: '공유 거래', value: row => row.link?.sharedTransactions ?? null },
  { name: '공유 계좌', value: row => row.link?.sharedAccounts ?? null },
  { name: '거리', value: row => row.link?.hops ?? null },
  { name: '직접 송금', value: row => row.link?.flowCount ?? null },
  { name: '같은 패턴', value: row => row.link ? Number(row.link.samePattern) : null },
];
// 행에 마우스를 올리면 보이는 Alert 자체 정보.
const rowSummary = row => [row.pattern, Number.isFinite(row.score) && `모델 ${row.score}점`, `거래 ${row.related.length}건`,
  ...amountText(row.amountByCurrency)].filter(Boolean).join('\n');
// 업무마다 그래프 구분 칸(색·모양)을 준다. 빠진 업무의 칸은 비워 두었다가 다음에 고른 업무가 가장 앞의 빈 칸을 받는다.
function useGroupSlots(codes) {
  const memory = useRef(new Map());
  const key = codes.join(' ');
  return useMemo(() => {
    const wanted = key ? key.split(' ') : [];
    const slots = new Map([...memory.current].filter(([code]) => wanted.includes(code)));
    for (const code of wanted) {
      if (slots.has(code)) continue;
      const used = new Set(slots.values());
      let slot = 0;
      while (used.has(slot)) slot++;
      slots.set(code, slot);
    }
    memory.current = slots;
    return slots;
  }, [key]);
}

function GroupSwatch({ slot }) {
  if (slot === undefined) return null;
  return <Text as="i" className="episode-bundle-swatch" aria-hidden="true"
    style={{ '--case-graph-swatch-ink': caseGroupColor(slot), '--case-graph-swatch-clip': caseShapeClip(caseGroupShape(slot)) }} />;
}

function CodeChip({ code, slot, note }) {
  return <Text as="span" className="episode-bundle-chip"><GroupSwatch slot={slot} /><Text as="code">{code}</Text>
    {note && <Text as="span">{note}</Text>}</Text>;
}

// 묶을 수 없는 Alert도 체크할 수 있다. 그래프로 연결을 확인하고 관리자에게 요청을 보낼 수 있게 한다.
function CandidateTable({ rows, picked, slots, onChange, query, onQuery, total, onlyLinked, onOnlyLinked, canFilter, noLinked }) {
  const filtered = query.trim() ? rows.filter(row => [row.code, row.pattern]
    .some(value => String(value ?? '').toLowerCase().includes(query.trim().toLowerCase()))) : rows;
  const sorting = useTableSort(filtered);
  const selection = useTableSelection(sorting.rows, undefined, undefined, { selected: picked, change: onChange });
  return <>
    <Box className="episode-bundle-search">
      <SearchField variant="compact" label="ID 또는 패턴 검색" placeholder="ID, 패턴" value={query}
        onChange={event => onQuery(event.target.value)} />
      {canFilter && <QueryCheck label="연결된 것만" checked={onlyLinked} onChange={onOnlyLinked} />}
      {noLinked && <StatusTag preset="neutral">연결 없음, 전체 표시</StatusTag>}
    </Box>
    <WorkflowTable label="묶을 Alert" summary={tableCount(filtered.length, total, '건', picked.size)} fill
      tableClassName="preview-case-table" selection={selection} compact tools={false}>
      <TableHeader><TableRow>
        <TableHead scope="col" aria-label="그래프 표식" />
        {linkColumns.map(({ name, value }) => <SortableTableHead key={name} sorting={sorting} column={name} value={value}>{name}</SortableTableHead>)}
      </TableRow></TableHeader>
      <TableBody>
        {sorting.rows.map(row => {
          const { link } = row;
          return <TableRow key={row.code} data-selected={picked.has(row.code) || undefined}>
            <TableCell><GroupSwatch slot={picked.has(row.code) ? slots.get(row.code) : undefined} /></TableCell>
            <TableRowHead><Text as="span" className="episode-bundle-target" title={rowSummary(row)}>
              <Text as="code" className={row.blockReason ? 'episode-bundle-muted' : undefined}>{row.code}</Text>
              {row.blockReason && <StatusTag preset="neutral">{row.blockReason}</StatusTag>}
            </Text></TableRowHead>
            <TableCell numeric>{link ? `${link.sharedTransactions}건` : ''}</TableCell>
            <TableCell numeric>{link ? `${link.sharedAccounts}개` : ''}</TableCell>
            <TableCell numeric>{link?.hops != null ? `${link.hops}홉` : link ? '—' : ''}</TableCell>
            <TableCell numeric stacked>{link?.flowCount ? <>
              <Text as="span">{link.flowCount}건</Text>
              {amountText(link.flowAmounts).map(text => <Text as="span" key={text}>{text}</Text>)}
            </> : link ? '0건' : ''}</TableCell>
            <TableCell>{link?.samePattern && <Check className="icon" aria-label="같은 패턴" />}</TableCell>
          </TableRow>;
        })}
        {!sorting.rows.length && <TableRow><TableCell colSpan={linkColumns.length + 1}>
          {rows.length ? '결과 없음' : '후보 없음'}
        </TableCell></TableRow>}
      </TableBody>
    </WorkflowTable>
  </>;
}
/**
 * Episode로 묶기·편입·연결 해제 창. 어디서 열었는지에 따라 후보가 다르다.
 * - 목록(row 없음): 묶을 수 있는 내 Alert 전부. initialCodes는 표에서 체크한 행이다.
 * - Alert 상세: 지금 Alert는 고정, 계좌·거래를 공유하는 내 Alert가 후보. initialCodes는 관련 탭 그래프에 넣은 업무다.
 * - Episode 상세: 이 Episode에 편입할, 계좌·거래를 공유하는 내 Alert가 후보.
 * - unlink: Episode에 연결된 Alert에서 해제할 것을 고른다.
 */
export function PreviewEpisodeDialog({ cases, row, save, onClose, unlink = false, initialCodes = [], initialTarget = '', onRelationRequest }) {
  const titleId = useId();
  const mode = unlink ? 'unlink' : row?.kind === 'Episode' ? 'episode' : row?.kind === 'Alert' ? 'alert' : 'list';
  const base = mode === 'alert' ? row : undefined;
  const byCode = useMemo(() => new Map(cases.map(item => [item.code, item])), [cases]);
  // 묶을 수 있는 업무: 연결 해제는 Episode에 연결된 Alert, 그 밖에는 내 담당·진행 중·미판정·미편입 Alert.
  const movable = useCallback(item => mode === 'unlink' ? Boolean(row.linkedAlertCodes?.includes(item.code)) : canTransferAlert(item),
    [mode, row]);
  const pool = useMemo(() => cases.filter(item => item.kind === 'Alert' && item.code !== row?.code
    && (mode === 'unlink' ? row.linkedAlertCodes?.includes(item.code) : true)), [cases, mode, row]);
  // 후보에는 묶을 수 없는 Alert도 모두 보이고 체크할 수 있다. 연결 해제는 그 Episode의 Alert만 고른다.
  const [pickedCodes, setPickedCodes] = useState(() => initialCodes.filter(code => mode === 'unlink'
    ? byCode.get(code) && movable(byCode.get(code)) : byCode.get(code)?.kind === 'Alert'));
  // 고른 업무 중 묶을 수 없는 Alert와 그 이유. 지금 보는 Alert도 포함한다. 있으면 저장 대신 요청을 보낸다.
  const blocked = mode === 'unlink' ? [] : [...new Set([base?.code, ...pickedCodes].filter(Boolean))]
    .map(code => byCode.get(code)).filter(item => item?.kind === 'Alert' && transferBlockReason(item))
    .map(item => ({ code: item.code, reason: transferBlockReason(item) }));
  const blockedCodes = new Set(blocked.map(item => item.code));
  const baseBlocked = blockedCodes.has(base?.code);
  const [onlyLinked, setOnlyLinked] = useState(true);
  const linkIndex = useMemo(() => bundleLinkIndex(cases), [cases]);
  const picked = useMemo(() => new Set(pickedCodes), [pickedCodes]);
  const episodes = cases.filter(item => item.kind === 'Episode' && item.open);
  const [method, setMethod] = useState(mode === 'episode' || initialTarget ? 'existing' : 'new');
  const [target, setTarget] = useState(mode === 'episode' ? row.code : initialTarget);
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [confirmedNewCode, setConfirmedNewCode] = useState('');
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [requestSent, setRequestSent] = useState(false);
  const movablePicks = pickedCodes.filter(code => !blockedCodes.has(code));
  const selected = base && !baseBlocked ? [base.code, ...movablePicks] : movablePicks;
  const creating = mode !== 'unlink' && method === 'new';
  const targetEpisode = mode === 'unlink' || creating ? undefined : episodes.find(item => item.code === target);
  const needsCompanion = creating && selected.length < 2;
  const newEpisodeCode = creating && !needsCompanion ? nextPreviewEpisodeCode(cases, selected[0]) : '';
  const valid = Boolean(!blocked.length && reason.trim() && selected.length && (mode === 'unlink' || newEpisodeCode || targetEpisode));
  const dissolves = mode === 'unlink' && previewEpisodeWillDissolve(row, selected.length);
  const label = mode === 'unlink' ? 'Alert 연결 해제' : mode === 'episode' ? 'Alert 편입' : 'Episode로 묶기';
  const fixture = currentPreviewUser()?.source === 'fixture';
  const showRequest = onRelationRequest && !requestSent && !result
    && (blocked.some(item => item.reason === '다른 담당자') || Boolean(targetEpisode && !targetEpisode.assigned));
  // 요청에는 묶을 Alert 전부(내 것과 다른 담당자 것)를 담는다.
  const requestCodes = [...new Set([...selected, ...blocked.filter(item => item.reason === '다른 담당자').map(item => item.code)])];
  // 그래프에는 편입할 기존 Episode, 지금 보는 Alert, 고른 Alert 순으로 넣는다. 묶을 수 없는 것도 넣어 연결을 확인하게 한다.
  const graphRows = [targetEpisode, base, ...pickedCodes.map(code => byCode.get(code))].filter(Boolean);
  const slots = useGroupSlots(graphRows.map(item => item.code));
  const groups = graphRows.map(item => {
    const slot = slots.get(item.code) ?? 0;
    return { id: item.code, transactionIds: new Set(item.related.map(record => record.code)), color: caseGroupColor(slot), shape: caseGroupShape(slot) };
  });
  const connection = bundleConnection(graphRows);
  // 후보 표: 지표는 지금 고른 묶음 전체와 비교한다. 고른 행은 맨 위, 나머지는 연결이 강한 순.
  const referenceKey = graphRows.map(item => item.code).join(' ');
  // 후보는 비지 않는다. '연결된 것만'에 걸리는 게 없으면 안내 태그와 함께 전부 보여 준다.
  const { candidateRows, noLinked } = useMemo(() => {
    const measure = bundleLinkMetrics(linkIndex, referenceKey ? referenceKey.split(' ').map(code => byCode.get(code)) : []);
    const hasReference = Boolean(referenceKey);
    const all = pool.map(item => {
      const isPicked = pickedCodes.includes(item.code);
      const link = isPicked ? null : measure(item);
      return { ...item, link, isPicked, linked: Boolean(link && link.hops !== null),
        blockReason: mode === 'unlink' || movable(item) ? '' : transferBlockReason(item) };
    });
    const filtering = mode !== 'unlink' && onlyLinked && hasReference;
    const linkedCount = all.filter(item => !item.isPicked && item.linked).length;
    const shown = filtering && linkedCount ? all.filter(item => item.isPicked || item.linked) : all;
    shown.sort((left, right) => right.isPicked - left.isPicked || right.linked - left.linked
      || (left.linked && right.linked ? compareBundleLinks(left, right) : 0)
      || Boolean(left.blockReason) - Boolean(right.blockReason) || compareBundleLinks(left, right));
    return { candidateRows: shown, noLinked: filtering && !linkedCount };
  }, [linkIndex, referenceKey, byCode, pool, pickedCodes, onlyLinked, mode, movable]);
  const movableTotal = pool.filter(movable).length;

  function changePicks(keys, checked) {
    setPickedCodes(previous => checked
      ? [...previous, ...keys.filter(code => !previous.includes(code))]
      : previous.filter(code => !keys.includes(code)));
  }

  // 서버 저장은 응답을 기다린다. 프리뷰 저장은 바로 끝난다.
  async function submit(event) {
    event.preventDefault();
    if (!valid || result) return;
    if (!confirmed) {
      setConfirmedNewCode(newEpisodeCode);
      setConfirmed(true);
      return;
    }
    const response = await save({ alertCodes: selected, episodeCode: mode === 'unlink' ? row.code : creating ? '' : target,
      expectedNewCode: confirmedNewCode, reason, unlink: mode === 'unlink' });
    if (response.ok) setResult(response.code);
    else setError(response.error);
  }

  return <DialogFrame ref={node => {
    if (node && !node.open) node.showModal();
  }} className={`case-judgment-dialog${result || confirmed ? '' : ' episode-bundle-dialog'}`} titleId={titleId}
    closeLabel="Episode 편집 창 닫기" title={label}
    onClose={() => onClose(Boolean(result))} onSubmit={submit}
    actions={(!result || mode !== 'unlink') && <>
      {showRequest && <ActionButton shape="pill" surface="floating"
        onClick={() => onRelationRequest(reason.trim().slice(0, 2000), () => setRequestSent(true), requestCodes)}>관리자에게 요청 보내기</ActionButton>}
      {confirmed && !result && <ActionButton shape="pill" surface="floating"
        onClick={() => { setConfirmed(false); setError(''); }}>내용 수정</ActionButton>}
      {!result && <PrimaryButton type="submit" tone="brand" disabled={!valid}>{confirmed ? label : '내용 확인'}</PrimaryButton>}
      {result && mode !== 'unlink' && <PrimaryButton as="a" href={`/episodes/${result}?tab=related${location.search.includes('data=sample') ? '&data=sample' : ''}`}>Episode 열기</PrimaryButton>}
    </>}>
    {result || confirmed ? <Box className="case-judgment-body">
      {result ? <Text role="status">{dissolves ? 'Episode 해체 완료' : mode === 'unlink' ? '연결 해제 완료' : creating ? '새 Episode 생성 완료' : 'Episode 편입 완료'} <Text as="code">{result}</Text></Text>
        : <Box className="case-judgment-summary">
          <Text className="episode-bundle-target">{dissolves ? 'Episode 해체(남는 Alert 2건 미만)' : mode === 'unlink' ? '연결 해제'
            : <><ArrowRight className="icon" aria-label="편입" />{creating && '새 Episode'}<Text as="code">{creating ? confirmedNewCode : target}</Text></>}</Text>
          <Box as="ul">{selected.map(code => <Box as="li" key={code}><Text as="code">{code}</Text></Box>)}</Box>
          <Text>{reason.trim()}</Text>
        </Box>}
      {error && <Text role="alert">{error}</Text>}
    </Box> : <Box className="episode-bundle-body">
      <Box className="episode-bundle-picker">
        {mode === 'episode' ? <Text className="episode-bundle-target"><ArrowRight className="icon" aria-label="대상" /><Text as="code">{row.code}</Text></Text>
          : mode !== 'unlink' && <QueryRadio label="편입 방식" items={methodItems} value={method} onChange={setMethod} />}
        {mode !== 'unlink' && (creating
          ? needsCompanion ? <Text role="status" className="case-judgment-note">2건 이상 선택</Text>
            : <Text className="episode-bundle-target"><ArrowRight className="icon" aria-label="생성 예정" /><Text as="code">{newEpisodeCode}</Text></Text>
          : <Box className="case-judgment-field">
            {mode !== 'episode' && <>
              <Text as="span">대상 Episode</Text>
              <GlideSelect fullWidth ariaLabel="대상 Episode" placeholder="선택"
                value={target} onChange={setTarget} options={episodes.map(item => item.code)} disabled={!episodes.length} />
              {!episodes.length && <Text className="case-judgment-note">진행 중 Episode 없음</Text>}
            </>}
            {targetEpisode && <Text>소속 <EpisodeAlertSummary codes={targetEpisode.linkedAlertCodes}
              complete={targetEpisode.linkedAlertCodesComplete} /></Text>}
          </Box>)}
        {blocked.length > 0 && <Callout className="case-judgment-bundle-notice">
          <Text as="strong" className="episode-bundle-target"><Ban className="icon" aria-hidden="true" />묶기 불가</Text>
          {blocked.map(item => <Text key={item.code} className="episode-bundle-target"><Text as="code">{item.code}</Text><StatusTag preset="neutral">{item.reason}</StatusTag></Text>)}
        </Callout>}
        <Box className="episode-bundle-candidates">
          <CandidateTable rows={candidateRows} picked={picked} slots={slots} onChange={changePicks} query={query}
            onQuery={setQuery} total={candidateRows.length} onlyLinked={onlyLinked} onOnlyLinked={setOnlyLinked}
            canFilter={mode !== 'unlink' && graphRows.length > 0} noLinked={noLinked} />
        </Box>
        <Box className="episode-bundle-chips" aria-label="고른 Alert">
          <CountTag label={mode === 'unlink' ? '해제' : '선택'} count={selected.length} />
          {base && <CodeChip code={base.code} slot={slots.get(base.code)} note="기준" />}
          {pickedCodes.map(code => <CodeChip key={code} code={code} slot={slots.get(code)}
            note={blocked.find(item => item.code === code)?.reason} />)}
          {mode !== 'unlink' && <CountTag label="묶을 수 있는 Alert" count={movableTotal} />}
        </Box>
        <Box as="label" className="case-judgment-field">변경 사유
          <Textarea required maxLength={4000} value={reason} onChange={event => setReason(event.target.value)} />
        </Box>
        {fixture && <Text className="case-judgment-note">이 탭에만 저장</Text>}
        {error && <Text role="alert">{error}</Text>}
        {requestSent && <Text role="status">요청 보냄</Text>}
      </Box>
      <Box className="episode-bundle-preview">
        <Box className="episode-bundle-connection" role="status">
          <Text as="strong">연결</Text>
          {graphRows.length < 2 ? <Text className="case-judgment-note">2건 이상 선택</Text> : <>
            <Box className="episode-bundle-chips">
              <CountTag label="공유 계좌" count={connection.accounts.length} unit="개" />
              <CountTag label="공유 거래" count={connection.transactions.length} />
            </Box>
            {connection.isolated.length > 0 && <Text className="episode-bundle-warning">
              <TriangleAlert className="icon" aria-hidden="true" />
              {connection.isolated.map(code => <Text as="code" key={code}>{code}</Text>)} 연결 없음
            </Text>}
          </>}
        </Box>
        <Suspense fallback={<Text className="preview-evidence-loading">불러오는 중</Text>}>
          <EpisodeBundleGraph rows={graphRows} groups={groups} />
        </Suspense>
      </Box>
    </Box>}
  </DialogFrame>;
}
