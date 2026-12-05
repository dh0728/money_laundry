import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  applyAlertSettingDraft, deleteAlertSettingDraft, fetchAlertSettings, saveAlertSettingDraft, validateAlertSetting,
} from '@/api/alertSettings';
import { ApiError } from '@/api/common';
import { Box, Heading, Text } from '@/components/layout-primitives';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { DialogFrame } from '../../components/dialog-parts';
import { FormDropdown, FormDropdownItem } from '../../components/form-dropdown';
import { ActionButton, PrimaryButton } from '../../components/primary-button';
import { Panel } from '../../components/panel';
import { ScreenActions } from '../../components/screen-actions';
import { StatusTag } from '../../components/semantic-tags';
import { tableCount, WorkflowTable } from '../../components/workflow-table';
import {
  changedFromDefault, changeMethod, changesFrom, changeValue, choiceText, daysText, differingKeys, emptyKeys, fieldGroups, formFromSetting, formInput,
  formValues, methodOf, problemsByField, rangeText, resetToDefaults, sameAsSetting, settingTime, settingValueText, valueType,
} from './alert-settings-logic';
import { formatValue, parseValue } from './rule-definition';
import { liveRules, problemText } from './live-rule-store';
import './preview-rule-workspace.css';
import './live-rule-engine.css';
import './live-alert-settings.css';

// Alert 생성 설정. 씨앗(모델이 고른 거래와 Alert 생성 룰의 근거 거래)을 Alert 로 묶는 방식과 그 값을 보고 고친다.
// 적용 중인 설정은 늘 하나이고 초안은 하나까지다. 묶는 방식마다 있는 값 · 범위 · 설명은 서버 카탈로그가, 값이 맞는지는 서버 검증이 정한다.
// 관리자는 값을 고쳐 초안으로 저장한 뒤 사유를 적어 적용한다. 관리자가 아니거나 서버 없이 실행하면 보기만 한다.

/** 사유의 길이. 서버의 제한과 같다. */
const commentLimit = 2000;

function SettingTime({ value }) {
  const text = settingTime(value);
  return text ? <Text as="time" dateTime={value}>{text}</Text> : '—';
}

const Fact = ({ label, children }) => <Box><Box as="dt">{label}</Box><Box as="dd">{children}</Box></Box>;

/** 묶는 방식과 정책 이름. 정책 이름은 이 설정으로 만든 Alert 의 근거에 남고, 값이 같으면 이름이 같다. */
function SettingIdentity({ setting }) {
  return <>
    <Fact label="묶는 방식">{setting.methodLabel}</Fact>
    <Fact label="정책 이름"><Text as="code">{setting.policyVersion}</Text>{setting.isDefault ? ' · 기본 설정' : ''}</Fact>
  </>;
}

function ActiveCard({ setting }) {
  // 처음부터 있는 기본 설정은 적용한 사람과 사유가 없다
  const builtIn = !setting.appliedBy && !setting.comment;
  return <Panel className="backtest-card" aria-label="적용 중인 설정">
    <Box as="header" className="backtest-card-heading"><Heading>적용 중인 설정</Heading><StatusTag preset="done">적용 중</StatusTag></Box>
    <Box as="dl" className="rule-condition-facts">
      <SettingIdentity setting={setting} />
      {!builtIn && <Fact label="적용한 사람">{setting.appliedBy ?? '—'}</Fact>}
      <Fact label="적용 시각"><SettingTime value={setting.appliedAt} /></Fact>
      {!builtIn && <Fact label="사유">{setting.comment ?? '—'}</Fact>}
    </Box>
    <Text className="backtest-meta">{builtIn ? '처음부터 적용돼 있는 설정입니다. ' : ''}새로 시작하는 분석은 이 설정으로 Alert 를 만듭니다.</Text>
  </Panel>;
}

function DraftCard({ draft }) {
  return <Panel className="backtest-card" aria-label="초안">
    <Box as="header" className="backtest-card-heading"><Heading>초안</Heading>
      {draft && <StatusTag preset="pending">적용 전</StatusTag>}</Box>
    {draft ? <>
      <Box as="dl" className="rule-condition-facts">
        <SettingIdentity setting={draft} />
        <Fact label="저장한 사람">{draft.author ?? '—'}</Fact>
        <Fact label="저장 시각"><SettingTime value={draft.savedAt} /></Fact>
      </Box>
      <Text className="backtest-meta">{draft.sameAsActive ? '적용 중인 설정과 값이 같아 적용할 수 없습니다.' : '적용하기 전에는 Alert 생성에 쓰이지 않습니다.'}</Text>
    </> : <Text className="backtest-meta">저장된 초안이 없습니다.</Text>}
  </Panel>;
}

/**
 * 묶음 하나(크기 · 기간 상한, 금액 흐름 …). 머리에 이름과 설명을 두고 그 아래에 값을 한 줄씩 놓는다.
 * 줄은 왼쪽부터 이름 · 설명 | 값 | 안내(범위 · 기본값 · 적용 중인 값) 세 칸이고, 모든 묶음에서 칸 너비가 같다.
 */
function SettingGroup({ group, children }) {
  return <Box as="section" className="alert-setting-group" aria-label={group.label}>
    <Box as="header" className="alert-setting-group-head">
      <Heading level={3}>{group.label}</Heading>
      {group.description && <Text className="alert-setting-note">{group.description}</Text>}
    </Box>
    <Box as="dl" className="alert-setting-rows">{children}</Box>
  </Box>;
}

/** 값 한 줄의 첫 칸: 이름과 그 아래의 설명 */
function SettingName({ field }) {
  return <Box as="dt">{field.label}{field.description && <Text as="span" className="alert-setting-note">{field.description}</Text>}</Box>;
}

/**
 * 설정 하나의 값(보기).
 * @param differs 다른 설정(적용 중인 설정)과 값이 다른 키. 초안을 보여 줄 때만 준다
 */
function SettingValues({ title, catalog, setting, differs }) {
  const method = methodOf(catalog, setting.method);
  if (!method) return <Panel className="alert-setting-values" aria-label={title}>
    <Heading>{title}</Heading>
    <Text role="alert">이 화면이 모르는 묶는 방식입니다({setting.method}). 화면을 새로 고쳐 주세요.</Text>
  </Panel>;
  return <Panel className="alert-setting-values" aria-label={title}>
    <Box as="header" className="alert-setting-head"><Heading>{title}</Heading><StatusTag preset="neutral">{method.label}</StatusTag></Box>
    <Text>{method.description}</Text>
    {fieldGroups(method).map(({ group, fields }) => <SettingGroup key={group.key} group={group}>
      {fields.map(field => {
        const value = setting.params[field.key];
        return <Box key={field.key} className="alert-setting-row">
          <SettingName field={field} />
          <Box as="dd" className="alert-setting-value">{settingValueText(field, value)}</Box>
          <Box as="dd" className="alert-setting-hint">
            {changedFromDefault(field, value) && <StatusTag preset="caution" emphasis="tint">기본값 {settingValueText(field, field.default)}</StatusTag>}
            {differs?.has(field.key) && <StatusTag preset="running" emphasis="tint">적용 중과 다름</StatusTag>}
          </Box>
        </Box>;
      })}
    </SettingGroup>)}
  </Panel>;
}

/** 숫자 칸. 입력하는 동안에는 적은 글자를 그대로 두고("0." 처럼 쓰다 만 값), 벗어나면 천 단위 쉼표로 보여 준다. */
function NumberField({ field, value, invalid, disabled, onChange }) {
  const type = valueType(field);
  const [text, setText] = useState(null);
  const shown = text ?? formatValue(value ?? undefined);
  return <Input className="rule-value" inputMode={type === 'int' ? 'numeric' : 'decimal'} aria-label={field.label} placeholder="값"
    value={shown} aria-invalid={invalid || undefined} disabled={disabled} size={Math.max(shown.length, 3)}
    onFocus={() => setText(formatValue(value ?? undefined))} onBlur={() => setText(null)}
    onChange={event => {
      const next = event.target.value.replace(type === 'int' ? /[^\d,]/g : /[^\d.,]/g, '').slice(0, 16);
      setText(next);
      onChange(parseValue(next, type));
    }} />;
}

/**
 * 설정 고치기. 묶는 방식을 고르고 그 방식의 값을 묶음별로 고친다.
 * @param problems 서버 검증이 값마다 준 문제(키 → 문구들). 확인하는 중에는 비어 있다
 * @param active 적용 중인 설정. 묶는 방식이 같으면 달라진 값에 적용 중인 값을 같이 보인다
 */
function SettingEditor({ catalog, form, active, problems, disabled, onMethod, onValue, onDefaults }) {
  const method = methodOf(catalog, form.method);
  const values = formValues(form);
  const comparable = active.method === form.method;
  const atDefaults = method.fields.every(field => values[field.key] === field.default);
  return <Panel className="alert-setting-values" aria-label="설정 고치기">
    <Box as="header" className="alert-setting-head"><Heading>설정 고치기</Heading></Box>
    <Box className="alert-setting-toolbar">
      <Box className="rule-condition">
        <FormDropdown label="묶는 방식" value={form.method} onValueChange={onMethod} disabled={disabled}>
          {catalog.methods.map(option => <FormDropdownItem key={option.key} value={option.key} disabled={!option.available}>
            {option.available ? option.label : `${option.label} (준비 중)`}</FormDropdownItem>)}
        </FormDropdown>
        {!comparable && <StatusTag preset="running" emphasis="tint">적용 중 {active.methodLabel}</StatusTag>}
      </Box>
      <ActionButton shape="pill" surface="floating" disabled={disabled || atDefaults} onClick={onDefaults}>기본값으로 채우기</ActionButton>
    </Box>
    <Text>{method.description}</Text>
    {(problems.get('method') ?? []).map(message => <Text key={message} role="alert" className="alert-setting-problem">{message}</Text>)}
    {fieldGroups(method).map(({ group, fields }) => <SettingGroup key={group.key} group={group}>
      {fields.map(field => {
        const value = values[field.key];
        const messages = value == null ? ['값을 입력해 주세요.'] : problems.get(field.key) ?? [];
        const activeValue = active.params[field.key];
        const days = daysText(field, value);
        return <Box key={field.key} className="alert-setting-row">
          <SettingName field={field} />
          <Box as="dd" className="alert-setting-value">
            <Box className="rule-condition">
              {field.choices
                ? <FormDropdown label={field.label} value={value == null ? '' : String(value)} disabled={disabled}
                  onValueChange={next => onValue(field.key, Number(next))}>
                  {field.choices.map(choice => <FormDropdownItem key={choice} value={String(choice)}>{choiceText(field, choice)}</FormDropdownItem>)}
                </FormDropdown>
                : <>
                  <NumberField field={field} value={value} invalid={messages.length > 0} disabled={disabled} onChange={next => onValue(field.key, next)} />
                  <Text as="span" className="rule-unit">{field.unit}</Text>
                  {/* 336 시간이 며칠인지 바로 보이게 한다 */}
                  {days && <Text as="span" className="alert-setting-note">= {days}</Text>}
                </>}
            </Box>
            {messages.map(message => <Text as="span" key={message} className="alert-setting-problem">{message}</Text>)}
          </Box>
          {/* 안내: 넣을 수 있는 범위, 그리고 적용 중인 값과 다르면 그 값(같으면 기본값) */}
          <Box as="dd" className="alert-setting-hint">
            {!field.choices && <Text as="span">{rangeText(field)}</Text>}
            {comparable && value !== activeValue
              ? <StatusTag preset="running" emphasis="tint">적용 중 {settingValueText(field, activeValue)}</StatusTag>
              : <Text as="span">기본값 {field.choices ? choiceText(field, field.default) : settingValueText(field, field.default)}</Text>}
          </Box>
        </Box>;
      })}
    </SettingGroup>)}
  </Panel>;
}

/** 고친 값을 서버가 확인한 결과. 저장하면 붙을 정책 이름과, 기본 설정 · 적용 중인 설정과 같은지를 보여 준다. */
function CheckSummary({ empty, checking, failure, check }) {
  const body = () => {
    if (empty > 0) return <Text>비어 있는 값이 {empty}개 있습니다. 값을 모두 넣어야 확인합니다.</Text>;
    if (failure) return <Text role="alert" className="alert-setting-problem">{failure}</Text>;
    if (checking || !check) return <Text className="backtest-meta">값을 확인하는 중입니다.</Text>;
    if (!check.ok) return <Text>고쳐야 할 곳이 {check.problems.length}개 있습니다. 값 아래의 안내를 확인해 주세요.</Text>;
    return <>
      <Box as="dl" className="rule-condition-facts">
        <Fact label="저장하면 붙을 정책 이름"><Text as="code">{check.policyVersion}</Text>{check.isDefault ? ' · 기본 설정' : ''}</Fact>
      </Box>
      <Text className="backtest-meta">{check.sameAsActive ? '적용 중인 설정과 같은 값입니다.' : '값이 모두 맞습니다. 초안으로 저장한 뒤 적용할 수 있습니다.'}</Text>
    </>;
  };
  return <Panel className="backtest-card" aria-label="확인 결과">
    <Box as="header" className="backtest-card-heading"><Heading>확인 결과</Heading>
      {!empty && !failure && !checking && check && <StatusTag preset={check.ok ? 'done' : 'caution'}>{check.ok ? '통과' : '고칠 곳 있음'}</StatusTag>}</Box>
    {body()}
  </Panel>;
}

/** 초안 삭제 확인 창. 지우고 나면 설정을 다시 읽어 돌려준다. */
function DraftDeleteDialog({ draft, onClose, onDone }) {
  const dialog = useRef(null);
  const titleId = useId();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { dialog.current.showModal(); }, []);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await deleteAlertSettingDraft();
      const next = await fetchAlertSettings();
      dialog.current.close();
      onDone(next);
    } catch (failure) {
      setError(problemText(failure, '초안을 삭제하지 못했습니다.'));
      setBusy(false);
    }
  }

  return <DialogFrame ref={dialog} className="rule-review-dialog" title="초안 삭제" titleId={titleId}
    onClose={onClose} onSubmit={submit}
    actions={<>
      <ActionButton shape="pill" surface="floating" onClick={() => dialog.current.close()}>취소</ActionButton>
      <PrimaryButton type="submit" tone="negative" disabled={busy}>삭제</PrimaryButton>
    </>}>
    <Box className="case-judgment-body">
      <Text>{draft.methodLabel} · <Text as="code">{draft.policyVersion}</Text></Text>
      <Text>저장해 둔 초안을 지웁니다. 적용 중인 설정과 지난 설정은 그대로 남습니다.</Text>
      {error && <Text role="alert" className="alert-setting-problem">{error}</Text>}
    </Box>
  </DialogFrame>;
}

/**
 * 초안 적용 확인 창. 무엇이 바뀌는지와 적용한 뒤의 일을 보여 주고 사유를 받는다.
 * 서버는 화면이 보던 초안(정책 이름)과 저장된 초안이 다르면 거절한다(409). 그때는 창을 닫을 때 설정을 다시 읽게 알린다.
 */
function ApplyDialog({ catalog, draft, active, onClose, onDone }) {
  const dialog = useRef(null);
  const field = useRef(null);
  const stale = useRef(false);
  const titleId = useId();
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const changes = changesFrom(catalog, draft, active);

  useEffect(() => {
    dialog.current.showModal();
    field.current?.focus();
  }, []);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const next = await applyAlertSettingDraft({ policyVersion: draft.policyVersion, comment: comment.trim() });
      // 적용됐으면 돌려받은 설정이 지금 것이다. 앞서 거절당한 적이 있어도 다시 읽지 않는다.
      stale.current = false;
      dialog.current.close();
      onDone(next);
    } catch (failure) {
      if (failure instanceof ApiError && failure.problem.status === 409) stale.current = true;
      setError(problemText(failure, '설정을 적용하지 못했습니다.'));
      setBusy(false);
    }
  }

  return <DialogFrame ref={dialog} className="rule-review-dialog" title="설정 적용" titleId={titleId}
    onClose={() => onClose(stale.current)} onSubmit={submit}
    actions={<>
      <ActionButton shape="pill" surface="floating" onClick={() => dialog.current.close()}>취소</ActionButton>
      <PrimaryButton type="submit" tone="brand" disabled={busy || !comment.trim()}>적용 확인</PrimaryButton>
    </>}>
    <Box className="case-judgment-body">
      <Text>{draft.methodLabel} · <Text as="code">{draft.policyVersion}</Text></Text>
      {changes
        ? <Box as="ul" className="case-judgment-targets" aria-label="바뀌는 값">
          {changes.map(({ field: item, from, to }) => <Box as="li" key={item.key}>
            {item.label} · {settingValueText(item, from)} → <Text as="strong">{settingValueText(item, to)}</Text></Box>)}
        </Box>
        : <Text>묶는 방식이 바뀝니다 · {active.methodLabel} → <Text as="strong">{draft.methodLabel}</Text></Text>}
      <Text className="workflow-rule-note">적용한 뒤 Alert 생성 단계에 들어가는 분석부터 이 설정을 씁니다.
        지금 열려 있는 Alert 는 만들 때의 설정대로 동결됩니다. 더 자라지 않고, 그 씨앗은 새 Alert 로 다시 묶이지 않습니다.</Text>
      <Box as="label" className="case-judgment-field">사유
        <Textarea ref={field} value={comment} rows={3} maxLength={commentLimit} required
          onChange={event => { setComment(event.target.value); setError(''); }} />
      </Box>
      {error && <Text role="alert" className="alert-setting-problem">{error}</Text>}
    </Box>
  </DialogFrame>;
}

/** 지난 설정. 새 설정을 적용할 때 물러난 것들이고 최근에 물러난 것부터 온다. */
function SettingHistory({ rows }) {
  return <Box as="section" className="alert-setting-history" aria-label="지난 설정">
    <WorkflowTable label="지난 설정" summary={tableCount(rows.length)} tools={false}>
      <TableHeader><TableRow>
        <TableHead scope="col">적용 시각</TableHead><TableHead scope="col">물러난 시각</TableHead>
        <TableHead scope="col">묶는 방식</TableHead><TableHead scope="col">정책 이름</TableHead>
        <TableHead scope="col">적용한 사람</TableHead><TableHead scope="col">사유</TableHead>
      </TableRow></TableHeader>
      <TableBody>
        {rows.map(row => <TableRow key={row.settingId}>
          <TableCell><SettingTime value={row.appliedAt} /></TableCell>
          <TableCell><SettingTime value={row.retiredAt} /></TableCell>
          <TableCell>{row.methodLabel}</TableCell>
          <TableCell><Text as="code">{row.policyVersion}</Text>{row.isDefault ? ' · 기본 설정' : ''}</TableCell>
          <TableCell>{row.appliedBy ?? '—'}</TableCell>
          <TableCell>{row.comment ?? '—'}</TableCell>
        </TableRow>)}
        {!rows.length && <TableRow><TableCell colSpan={6}>지난 설정이 없습니다. 새 설정을 적용하면 그 전의 설정이 여기에 남습니다.</TableCell></TableRow>}
      </TableBody>
    </WorkflowTable>
  </Box>;
}

export function LiveAlertSettings({ actionsHost }) {
  const [view, setView] = useState(null);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  // 고치고 있는 값. 초안이 있으면 초안에서, 없으면 적용 중인 설정에서 시작한다. 관리자가 아니면 쓰지 않는다.
  const [form, setForm] = useState(null);
  const [check, setCheck] = useState(null);
  const [checking, setChecking] = useState(false);
  const [checkFailure, setCheckFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(null);
  const sequence = useRef(0);

  /** 서버가 준 설정으로 화면을 바꾸고, 고치던 값은 버리고 저장된 것(초안, 없으면 적용 중인 설정)에서 다시 시작한다. */
  const adopt = loaded => {
    setView(loaded);
    setForm(formFromSetting(loaded.catalog, loaded.draft ?? loaded.active, loaded.active));
    setFailure('');
  };

  useEffect(() => {
    let current = true;
    fetchAlertSettings().then(loaded => { if (current) adopt(loaded); },
      error => { if (current) setFailure(problemText(error, 'Alert 생성 설정을 불러오지 못했습니다.')); });
    return () => { current = false; };
  }, [attempt]);

  const editable = view?.canApply === true;
  const catalog = view?.catalog;
  const input = useMemo(() => (editable && form ? formInput(catalog, form) : null), [editable, catalog, form]);

  // 값을 고칠 때마다 0.3초 모아서 검증한다. 늦게 온 응답은 버린다. 빈 값이 있으면 보내지 않는다.
  useEffect(() => {
    const turn = ++sequence.current;
    if (!input) {
      setCheck(null);
      setChecking(false);
      return undefined;
    }
    setChecking(true);
    const timer = window.setTimeout(() => {
      validateAlertSetting(input).then(result => {
        if (turn !== sequence.current) return;
        setCheck(result);
        setCheckFailure('');
        setChecking(false);
      }, error => {
        if (turn !== sequence.current) return;
        // 앞서 받은 결과는 고치기 전 값의 것이라 지운다
        setCheck(null);
        setCheckFailure(problemText(error, '값을 확인하지 못했습니다.'));
        setChecking(false);
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [input]);

  // 저장된 것(초안, 없으면 적용 중인 설정)과 다르게 고친 값이 있는가
  const stored = view ? view.draft ?? view.active : null;
  const dirty = Boolean(editable && form && stored && !sameAsSetting(catalog, form, stored));
  // 고친 값이 있으면 탭을 닫거나 새로고침할 때 브라우저가 묻는다.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (failure) return <Panel className="rule-load-failure">
    <Heading>Alert 생성 설정을 열 수 없습니다.</Heading>
    <Text role="alert">{failure}</Text>
    <ActionButton shape="pill" surface="floating" onClick={() => setAttempt(value => value + 1)}>다시 시도</ActionButton>
  </Panel>;
  if (!view) return <Panel aria-busy="true"><Heading>Alert 생성 설정을 불러오는 중입니다.</Heading></Panel>;

  const { active, draft, history } = view;
  const note = !liveRules ? '샘플 데이터입니다. 서버에 연결하지 않아 기본 설정만 보여 줍니다.'
    : !editable ? '설정은 관리자가 바꿉니다. 여기서는 보기만 합니다.' : '';

  // 이 화면은 상단 메뉴에 없고 룰 만들기의 템플릿 목록에서 들어온다. 돌아가는 버튼을 하단에 둔다.
  const back = <PrimaryButton tone="inverse" as="a" href="/rules/new">룰 만들기로</PrimaryButton>;

  // 보기만 하는 화면: 초안의 값은 적용 중인 설정과 다를 때만 따로 보여 준다
  if (!editable || !form || !methodOf(catalog, form.method)) {
    return <Box as="section" className="screen-section workflow-panel workflow-alert-settings" aria-label="Alert 생성 설정">
      {note && <Text className="workflow-rule-note">{note}</Text>}
      <Box className="backtest-grid">
        <ActiveCard setting={active} />
        <DraftCard draft={draft} />
      </Box>
      <SettingValues title="적용 중인 값" catalog={catalog} setting={active} />
      {draft && !draft.sameAsActive
        && <SettingValues title="초안의 값" catalog={catalog} setting={draft} differs={differingKeys(draft, active) ?? undefined} />}
      <SettingHistory rows={history} />
      <ScreenActions host={actionsHost} stackOnNarrow>{back}</ScreenActions>
    </Box>;
  }

  const method = methodOf(catalog, form.method);
  const empty = emptyKeys(method, formValues(form)).length;
  const shownCheck = checking ? null : check;
  const problems = problemsByField(shownCheck?.problems ?? []);
  const change = update => {
    setForm(update);
    setMessage('');
    setNotice('');
  };
  const saveBlocked = !dirty ? (draft ? '저장된 초안과 같은 값입니다.' : '적용 중인 설정과 같은 값입니다.')
    : empty ? '비어 있는 값이 있습니다.' : checking || !check ? '값을 확인하는 중입니다.' : !check.ok ? '고쳐야 할 값이 있습니다.' : '';
  const applyBlocked = !draft ? '저장된 초안이 없습니다.' : dirty ? '고친 값을 먼저 초안으로 저장해 주세요.'
    : draft.sameAsActive ? '적용 중인 설정과 값이 같습니다.' : '';

  async function save() {
    if (saveBlocked || busy || !input) return;
    setBusy(true);
    setMessage('');
    setNotice('');
    try {
      // 저장한 값이 그대로 초안이 되므로 고치던 값은 두고 서버의 설정만 바꾼다
      setView(await saveAlertSettingDraft(input));
      setNotice('초안을 저장했습니다. 적용하기 전에는 Alert 생성에 쓰이지 않습니다.');
    } catch (error) {
      setMessage(problemText(error, '초안을 저장하지 못했습니다.'));
    } finally {
      setBusy(false);
    }
  }
  const reload = () => fetchAlertSettings().then(adopt, error => setMessage(problemText(error, 'Alert 생성 설정을 다시 불러오지 못했습니다.')));

  return <Box as="section" className="screen-section workflow-panel workflow-alert-settings" aria-label="Alert 생성 설정">
    <Box className="backtest-grid">
      <ActiveCard setting={active} />
      <DraftCard draft={draft} />
      <CheckSummary empty={empty} checking={checking} failure={checkFailure} check={check} />
    </Box>
    {notice && <Text role="status" className="workflow-rule-note">{notice}</Text>}
    {message && <Text role="alert" className="alert-setting-problem">{message}</Text>}
    <SettingEditor catalog={catalog} form={form} active={active} problems={problems} disabled={busy}
      onMethod={key => change(current => changeMethod(current, key))}
      onValue={(key, value) => change(current => changeValue(current, key, value))}
      onDefaults={() => change(current => resetToDefaults(catalog, current))} />
    {/* 묶는 방식이 다르면 위에서 값을 견줄 수 없어 적용 중인 값을 따로 보여 준다 */}
    {active.method !== form.method && <SettingValues title="적용 중인 값" catalog={catalog} setting={active} />}
    <SettingHistory rows={history} />
    <ScreenActions host={actionsHost} stackOnNarrow>
      <PrimaryButton tone="negative" disabled={!draft || busy} aria-haspopup="dialog" onClick={() => setDialog('delete')}>초안 삭제</PrimaryButton>
      {back}
      {/* 초기화: 저장하지 않은 수정을 전부 버리고 저장된 값(초안, 없으면 적용 중인 설정)으로 돌아간다. 기본값으로 채우기와는 다르다. */}
      <PrimaryButton tone="inverse" disabled={!dirty || busy} title="저장하지 않은 수정을 버리고 저장된 값으로 돌아갑니다."
        onClick={() => change(() => formFromSetting(catalog, stored, active))}>초기화</PrimaryButton>
      <PrimaryButton tone="brand" disabled={Boolean(saveBlocked) || busy} title={saveBlocked || undefined}
        onHold={() => void save()}>초안 저장</PrimaryButton>
      <PrimaryButton tone="brand" disabled={Boolean(applyBlocked) || busy} title={applyBlocked || undefined} aria-haspopup="dialog"
        onClick={() => setDialog('apply')}>적용</PrimaryButton>
    </ScreenActions>
    {dialog === 'delete' && draft && <DraftDeleteDialog draft={draft} onClose={() => setDialog(null)} onDone={next => {
      adopt(next);
      setNotice('초안을 삭제했습니다.');
    }} />}
    {dialog === 'apply' && draft && <ApplyDialog catalog={catalog} draft={draft} active={active}
      onClose={stale => {
        setDialog(null);
        // 다른 곳에서 초안이나 적용 중인 설정이 바뀌었다. 지금 것을 다시 읽는다.
        if (stale) void reload();
      }}
      onDone={next => {
        adopt(next);
        setNotice('설정을 적용했습니다. 적용한 뒤 Alert 생성 단계에 들어가는 분석부터 쓰입니다.');
      }} />}
  </Box>;
}
