import { expect, it } from 'vitest';
import { ALL_OWNER_TYPES, matchesOwnerType, ownerTypeCondition, ownerTypeGroup, ownerTypeLabel, ownerTypeOptions } from './owner-type';

it('소유주 유형의 화면 이름: 네 유형은 옮기고, 뜻을 모르는 값은 원래 단어로 보이고, 유형을 싣지 않는 출처는 비운다', () => {
  expect(ownerTypeLabel('Corporation')).toBe('법인');
  expect(ownerTypeLabel('Partnership')).toBe('파트너십');
  expect(ownerTypeLabel('Sole Proprietorship')).toBe('개인사업자');
  expect(ownerTypeLabel('Individual')).toBe('개인');
  expect(ownerTypeLabel('Country')).toBe('기타 · Country');
  expect(ownerTypeLabel('Direct')).toBe('기타 · Direct');
  // 객체에 원래 있는 이름과 겹쳐도 유형으로 보지 않는다
  expect(ownerTypeLabel('toString')).toBe('기타 · toString');
  expect(ownerTypeLabel(null)).toBe('유형 없음');
  expect(ownerTypeLabel(undefined)).toBe('');
});

it('필터 값은 서버의 ownerTypes와 같고, 전체는 조건을 보내지 않는다', () => {
  expect(ownerTypeOptions).toEqual([
    { value: 'ALL', label: '전체 유형' }, { value: 'Corporation', label: '법인' }, { value: 'Partnership', label: '파트너십' },
    { value: 'Sole Proprietorship', label: '개인사업자' }, { value: 'Individual', label: '개인' }, { value: 'OTHER', label: '기타' },
  ]);
  expect(ownerTypeCondition(ALL_OWNER_TYPES)).toBeUndefined();
  expect(ownerTypeCondition(undefined)).toBeUndefined();
  expect(ownerTypeCondition('Individual')).toEqual(['Individual']);
  expect(ownerTypeCondition('OTHER')).toEqual(['OTHER']);
});

it('네 유형이 아닌 값과 유형 없음은 기타로 묶고, 유형을 모르는 줄은 거르지 않는다', () => {
  expect(ownerTypeGroup('Individual')).toBe('Individual');
  expect(ownerTypeGroup('Country')).toBe('OTHER');
  expect(ownerTypeGroup(null)).toBe('OTHER');
  expect(matchesOwnerType('Corporation', 'Corporation')).toBe(true);
  expect(matchesOwnerType('Corporation', 'Individual')).toBe(false);
  expect(matchesOwnerType('Direct', 'OTHER')).toBe(true);
  expect(matchesOwnerType(null, 'OTHER')).toBe(true);
  expect(matchesOwnerType('Corporation', ALL_OWNER_TYPES)).toBe(true);
  expect(matchesOwnerType(undefined, 'Individual')).toBe(true);
});
