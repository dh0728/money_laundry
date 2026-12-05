const patternAliases = {
  'GATHER-SCATTER': 'GA-SC',
  'SCATTER-GATHER': 'SC-GA',
  'G-SCATTER': 'GA-SC',
  'S-GATHER': 'SC-GA',
};

// Alert 유형 모델이 판정하는 6유형. IBM 원본 라벨 중 나머지(STACK·BIPARTITE 등)는 참고로만 보인다.
const supportedPatterns = new Set(['FAN-OUT', 'FAN-IN', 'GA-SC', 'SC-GA', 'CYCLE', 'RANDOM']);

export function dashboardPattern(label) {
  const key = label.trim().toUpperCase();
  const name = patternAliases[key] ?? (supportedPatterns.has(key) ? key : label);
  return { name, supported: supportedPatterns.has(name) };
}
