import { describe, expect, it } from 'vitest';
import { alertTypeTooltip } from './alert-type.js';

describe('alertTypeTooltip', () => {
  it('6유형을 확률 높은 순으로 적는다', () => {
    const type = { code: 'CYCLE', probability: 0.62, probabilities: {
      FAN_OUT: 0.12, FAN_IN: 0.08, CYCLE: 0.62, SCATTER_GATHER: 0.09, GATHER_SCATTER: 0.05, RANDOM: 0.04 } };
    expect(alertTypeTooltip(type)).toBe(
      'Cycle 62.0%\nFan-out 12.0%\nScatter-gather 9.0%\nFan-in 8.0%\nGather-scatter 5.0%\nRandom 4.0%');
  });

  it('확률이 없으면 툴팁을 두지 않는다', () => {
    expect(alertTypeTooltip(undefined)).toBeUndefined();
    expect(alertTypeTooltip({ code: 'CYCLE' })).toBeUndefined();
  });
});
