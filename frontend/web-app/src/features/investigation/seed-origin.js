import { modelRiskBand } from '../settings/model-risk-settings';

// 사건(Alert · Episode)의 씨앗을 누가 골랐는가. 서버 요약의 seedSources {both, model, rule} 로 정한다.
// both 는 모델과 Alert 생성 룰이 같이 고른 씨앗, model 은 모델만, rule 은 룰만 고른 씨앗의 수다. 셋의 합이 씨앗 수다.

/**
 * 사건 하나의 씨앗 출처.
 * - both: 모델과 룰이 같이 고른 씨앗이 하나라도 있다("룰 일치")
 * - rule: 룰만 고른 씨앗뿐이다("룰 단독"). 모델 점수는 기준보다 낮다
 * - model: 그 밖. 모델이 고른 씨앗이 있고, 룰과 겹친 씨앗은 없다
 * 요약에 seedSources 가 없으면(룰 씨앗이 생기기 전에 만든 요약) 모델로 본다.
 */
export function seedOrigin(sources) {
  if (!sources) return 'model';
  if (sources.both > 0) return 'both';
  return !(sources.model > 0) && sources.rule > 0 ? 'rule' : 'model';
}

export const seedOriginLabels = { both: '룰 일치', model: '모델', rule: '룰 단독' };
/** 필터에 놓는 순서 */
export const seedOriginOptions = ['both', 'model', 'rule'].map(value => ({ value, label: seedOriginLabels[value] }));

/** 룰이 고른 씨앗으로 생긴 업무가 하나라도 있는가. 없으면 씨앗 출처로 가르거나 줄 세울 것이 없다 */
export const hasRuleSeeds = rows => rows.some(row => row.seedOrigin === 'both' || row.seedOrigin === 'rule');

const bandRank = { high: 2, medium: 1, low: 0 };
const originRank = { both: 2, model: 1, rule: 0 };

/**
 * 검토 우선순의 값. 클수록 먼저 본다: 위험 구간(위험 > 주의 > 낮음) → 씨앗 출처(룰 일치 > 모델 > 룰 단독) → 모델 점수.
 * 위험 구간은 화면 설정의 구간 그대로다. 씨앗 출처가 없는 행(샘플)은 값이 없다.
 */
export function reviewPriority(row) {
  if (!row.seedOrigin || !Number.isFinite(row.score)) return undefined;
  return (bandRank[modelRiskBand(row.score)] ?? 0) * 10000 + originRank[row.seedOrigin] * 1000 + row.score;
}

/** "씨앗 12건 가운데 모델·룰 일치 3건 · 룰만 1건". 룰이 고른 씨앗이 없으면 빈 글자 */
export function seedSourceSummary(sources) {
  if (!sources || !(sources.both > 0 || sources.rule > 0)) return '';
  const total = (sources.both ?? 0) + (sources.model ?? 0) + (sources.rule ?? 0);
  const parts = [sources.both > 0 && `모델·룰 일치 ${sources.both}건`, sources.rule > 0 && `룰만 ${sources.rule}건`].filter(Boolean);
  return `씨앗 ${total}건 가운데 ${parts.join(' · ')}`;
}
