import { expect, it } from 'vitest';
import { hasRuleSeeds, reviewPriority, seedOrigin, seedOriginOptions, seedSourceSummary } from './seed-origin';

it('씨앗 출처는 겹친 씨앗이 있으면 룰 일치, 룰만 고른 씨앗뿐이면 룰 단독, 그 밖은 모델이다', () => {
  expect(seedOrigin({ both: 1, model: 4, rule: 2 })).toBe('both');
  expect(seedOrigin({ both: 0, model: 0, rule: 3 })).toBe('rule');
  expect(seedOrigin({ both: 0, model: 5, rule: 0 })).toBe('model');
  // 모델 씨앗에 룰만 고른 씨앗이 섞였어도 겹친 씨앗이 없으면 모델이다
  expect(seedOrigin({ both: 0, model: 5, rule: 2 })).toBe('model');
  // 룰 씨앗이 생기기 전에 만든 요약에는 키가 없다
  expect(seedOrigin(undefined)).toBe('model');
  expect(seedOriginOptions).toEqual([{ value: 'both', label: '룰 일치' }, { value: 'model', label: '모델' }, { value: 'rule', label: '룰 단독' }]);
});

it('검토 우선순은 위험 구간이 먼저이고, 같은 구간에서는 룰 일치 > 모델 > 룰 단독, 그다음이 점수다', () => {
  const row = (code, score, seedOrigin) => ({ code, score, seedOrigin });
  // 기본 위험 구간: 90점 이상 위험, 70점 이상 주의
  const rows = [row('모델 95', 95, 'model'), row('일치 91', 91, 'both'), row('모델 89', 89, 'model'), row('일치 72', 72, 'both'),
    row('단독 71', 71, 'rule'), row('모델 60', 60, 'model'), row('일치 12', 12, 'both'), row('단독 30', 30, 'rule')];
  expect(rows.toSorted((left, right) => reviewPriority(right) - reviewPriority(left)).map(item => item.code))
    .toEqual(['일치 91', '모델 95', '일치 72', '모델 89', '단독 71', '일치 12', '모델 60', '단독 30']);
  // 씨앗 출처가 없는 행(샘플)과 점수가 없는 행은 값이 없다
  expect(reviewPriority({ score: 95 })).toBeUndefined();
  expect(reviewPriority({ seedOrigin: 'both' })).toBeUndefined();
});

it('룰이 고른 씨앗으로 생긴 업무가 있는지 가린다', () => {
  expect(hasRuleSeeds([{ seedOrigin: 'model' }, {}])).toBe(false);
  expect(hasRuleSeeds([{ seedOrigin: 'model' }, { seedOrigin: 'rule' }])).toBe(true);
});

it('씨앗 출처 한 줄은 룰이 고른 씨앗이 있을 때만 적는다', () => {
  expect(seedSourceSummary({ both: 3, model: 8, rule: 1 })).toBe('씨앗 12건 가운데 모델·룰 일치 3건 · 룰만 1건');
  expect(seedSourceSummary({ both: 0, model: 0, rule: 4 })).toBe('씨앗 4건 가운데 룰만 4건');
  expect(seedSourceSummary({ both: 2, model: 0, rule: 0 })).toBe('씨앗 2건 가운데 모델·룰 일치 2건');
  expect(seedSourceSummary({ both: 0, model: 8, rule: 0 })).toBe('');
  expect(seedSourceSummary(undefined)).toBe('');
});
