import { PatternTag, StatusTag } from '../../components/semantic-tags';
import { Box, Text } from '../../components/layout-primitives';
import { alertTypeProbabilities, alertTypeStatusLabels } from './alert-type.js';
import './alert-type-tags.css';

const statusPresets = { PENDING: 'pending', RUNNING: 'running', FAILED: 'failed' };

/** Alert 는 가장 높은 유형과 그 확률, Episode 는 묶인 Alert 들의 유형. 재판정 중이면 그 상태를 붙인다. */
export function CasePatternTags({ row }) {
  const status = row.alertType?.status;
  const patterns = (row.patterns ?? [row.pattern]).filter(Boolean);
  return <>
    {patterns.map(pattern => <PatternTag key={pattern}>{pattern}</PatternTag>)}
    {alertTypeStatusLabels[status] && <StatusTag preset={statusPresets[status]} emphasis="tint">
      {alertTypeStatusLabels[status]}
    </StatusTag>}
  </>;
}

/** Alert 유형 모델이 준 6유형 확률. 높고 낮음의 기준선 없이 확률만 보인다. */
export function AlertTypeBars({ type }) {
  const rows = alertTypeProbabilities(type);
  if (!rows.length) return null;
  return <Box as="ul" className="alert-type-bars" aria-label="유형 확률">
    {rows.map(row => {
      const percent = (row.probability * 100).toFixed(1);
      return <Box as="li" key={row.code}>
        <PatternTag emphasis="tint">{row.name}</PatternTag>
        <Box className="alert-type-bar" role="presentation">
          <Box className="alert-type-bar-fill" style={{ '--alert-type-share': `${percent}%` }} />
        </Box>
        <Text as="span" className="alert-type-bar-value">{percent}%</Text>
      </Box>;
    })}
  </Box>;
}
