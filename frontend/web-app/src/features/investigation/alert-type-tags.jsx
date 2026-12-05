import { useEffect, useRef } from 'react';
import { bindTooltip } from '../../components/components.js';
import { PatternTag, StatusTag } from '../../components/semantic-tags';
import { Box } from '../../components/layout-primitives';
import { alertTypeStatusLabels, alertTypeTooltip } from './alert-type.js';

const statusPresets = { PENDING: 'pending', RUNNING: 'running', FAILED: 'failed' };

/** Alert 유형 태그. 커서를 올리면 6유형과 확률을 높은 순으로 보인다. */
function AlertTypeTag({ pattern, type }) {
  const trigger = useRef(null);
  const label = alertTypeTooltip(type);
  useEffect(() => label ? bindTooltip(trigger.current, document.getElementById('tooltip')) : undefined, [label]);
  return <Box as="span" ref={trigger} aria-label={label} data-tooltip-lines="" tabIndex={label ? 0 : undefined}>
    <PatternTag>{pattern}</PatternTag>
  </Box>;
}

/** Alert 는 가장 높은 유형과 그 확률, Episode 는 묶인 Alert 들의 유형. 재판정 중이면 그 상태를 붙인다. */
export function CasePatternTags({ row }) {
  const status = row.alertType?.status;
  const patterns = (row.patterns ?? [row.pattern]).filter(Boolean);
  return <>
    {patterns.map(pattern => <AlertTypeTag key={pattern} pattern={pattern} type={row.alertType} />)}
    {alertTypeStatusLabels[status] && <StatusTag preset={statusPresets[status]} emphasis="tint">
      {alertTypeStatusLabels[status]}
    </StatusTag>}
  </>;
}
