// Alert 유형 모델 결과(board 의 alertType)를 화면 값으로 바꾼다. 유형은 Alert 하나에 붙고,
// 모델이 준 6유형 확률을 그대로 보여 준다(확신 높음·낮음 같은 표시는 두지 않는다).

/** 모델의 유형 순서와 화면 이름. 이름은 PatternTag 가 줄여 쓰는 이름과 같다. */
export const alertTypes = [
  { code: 'FAN_OUT', name: 'Fan-out' },
  { code: 'FAN_IN', name: 'Fan-in' },
  { code: 'CYCLE', name: 'Cycle' },
  { code: 'SCATTER_GATHER', name: 'Scatter-gather' },
  { code: 'GATHER_SCATTER', name: 'Gather-scatter' },
  { code: 'RANDOM', name: 'Random' },
];
const names = Object.fromEntries(alertTypes.map(type => [type.code, type.name]));
export const alertTypeName = code => names[code];

/** 거래를 빼거나 옮긴 뒤의 재판정 상태. 판정이 끝난 상태(JUDGED)는 표시하지 않는다. */
export const alertTypeStatusLabels = { PENDING: '재판정 대기', RUNNING: '재판정 중', FAILED: '재판정 실패' };

/** 'Cycle 62%' 처럼 가장 높은 유형과 그 확률. 판정 결과가 없으면 undefined. */
export function alertTypePattern(type) {
  if (!type?.code) return undefined;
  return `${names[type.code]} ${Math.round(type.probability * 100)}%`;
}

/** 툴팁 글: 6유형을 확률 높은 순으로 한 줄에 하나씩('Cycle 62.0%'). 확률이 없으면 undefined. */
export function alertTypeTooltip(type) {
  if (!type?.probabilities) return undefined;
  return alertTypes.map(({ code, name }) => ({ name, probability: type.probabilities[code] ?? 0 }))
    .sort((a, b) => b.probability - a.probability)
    .map(({ name, probability }) => `${name} ${(probability * 100).toFixed(1)}%`).join('\n');
}

/** Episode 에 묶인 Alert 들의 가장 높은 유형 이름(중복 없이, 모델 순서). */
export function episodeTypeNames(alertTypes_) {
  const codes = new Set((alertTypes_ ?? []).flatMap(entry => entry.type?.code ? [entry.type.code] : []));
  return alertTypes.filter(type => codes.has(type.code)).map(type => type.name);
}
