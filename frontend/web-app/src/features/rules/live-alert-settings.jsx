import React, { useEffect, useState } from 'react';
import { fetchAlertSettings } from '@/api/alertSettings';
import { Box, Heading, Text } from '@/components/layout-primitives';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ActionButton } from '../../components/primary-button';
import { Panel } from '../../components/panel';
import { StatusTag } from '../../components/semantic-tags';
import { tableCount, WorkflowTable } from '../../components/workflow-table';
import { changedFromDefault, differingKeys, fieldGroups, methodOf, settingTime, settingValueText } from './alert-settings-logic';
import { liveRules, problemText } from './live-rule-store';
import './preview-rule-workspace.css';
import './live-rule-engine.css';
import './live-alert-settings.css';

// Alert 생성 설정. 씨앗(모델이 고른 거래와 Alert 생성 룰의 근거 거래)을 Alert 로 묶는 방식과 그 값을 보여 준다.
// 적용 중인 설정은 늘 하나이고 초안은 하나까지다. 묶는 방식마다 있는 값과 그 설명은 서버 카탈로그가 정한다.
// 지금은 보기만 한다. 값 고치기 · 초안 저장 · 적용은 다음 단계에서 붙인다.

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
 * 설정 하나의 값. 묶음(크기 · 기간 상한, 금액 흐름 …)마다 값과 설명을 늘어놓는다.
 * @param differs 다른 설정(적용 중인 설정)과 값이 다른 키. 초안을 보여 줄 때만 준다
 */
function SettingValues({ title, catalog, setting, differs }) {
  const method = methodOf(catalog, setting.method);
  if (!method) return <Panel className="alert-setting-values" aria-label={title}>
    <Heading>{title}</Heading>
    <Text role="alert">이 화면이 모르는 묶는 방식입니다({setting.method}). 화면을 새로 고쳐 주세요.</Text>
  </Panel>;
  return <Panel className="alert-setting-values" aria-label={title}>
    <Box as="header" className="backtest-card-heading"><Heading>{title}</Heading><StatusTag preset="neutral">{method.label}</StatusTag></Box>
    <Text>{method.description}</Text>
    {fieldGroups(method).map(({ group, fields }) => <Box as="section" key={group.key} className="alert-setting-group" aria-label={group.label}>
      <Heading level={3}>{group.label}</Heading>
      {group.description && <Text className="alert-setting-note">{group.description}</Text>}
      <Box as="dl" className="rule-condition-facts alert-setting-facts">
        {fields.map(field => {
          const value = setting.params[field.key];
          return <Box key={field.key}>
            <Box as="dt">{field.label}</Box>
            <Box as="dd">{settingValueText(field, value)}
              {changedFromDefault(field, value) && <> <StatusTag preset="caution" emphasis="tint">기본값 {settingValueText(field, field.default)}</StatusTag></>}
              {differs?.has(field.key) && <> <StatusTag preset="running" emphasis="tint">적용 중과 다름</StatusTag></>}
            </Box>
            {field.description && <Box as="dd" className="alert-setting-note">{field.description}</Box>}
          </Box>;
        })}
      </Box>
    </Box>)}
  </Panel>;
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

export function LiveAlertSettings() {
  const [view, setView] = useState(null);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    fetchAlertSettings().then(loaded => {
      if (!current) return;
      setView(loaded);
      setFailure('');
    }, error => { if (current) setFailure(problemText(error, 'Alert 생성 설정을 불러오지 못했습니다.')); });
    return () => { current = false; };
  }, [attempt]);

  if (failure) return <Panel className="rule-load-failure">
    <Heading>Alert 생성 설정을 열 수 없습니다.</Heading>
    <Text role="alert">{failure}</Text>
    <ActionButton shape="pill" surface="floating" onClick={() => setAttempt(value => value + 1)}>다시 시도</ActionButton>
  </Panel>;
  if (!view) return <Panel aria-busy="true"><Heading>Alert 생성 설정을 불러오는 중입니다.</Heading></Panel>;

  const { catalog, active, draft, history } = view;
  // 초안의 값은 적용 중인 설정과 다를 때만 따로 보여 준다
  const draftDiffers = draft && !draft.sameAsActive;
  return <Box as="section" className="screen-section workflow-panel workflow-alert-settings" aria-label="Alert 생성 설정">
    {!liveRules && <Text className="workflow-rule-note">샘플 데이터입니다. 서버에 연결하지 않아 기본 설정만 보여 줍니다.</Text>}
    <Box className="backtest-grid">
      <ActiveCard setting={active} />
      <DraftCard draft={draft} />
    </Box>
    <SettingValues title="적용 중인 값" catalog={catalog} setting={active} />
    {draftDiffers && <SettingValues title="초안의 값" catalog={catalog} setting={draft} differs={differingKeys(draft, active) ?? undefined} />}
    <SettingHistory rows={history} />
  </Box>;
}
