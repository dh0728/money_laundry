/**
 * 소유주 유형(core.owners.entity_type). 서버는 적재 때 원본 소유주 이름에서 뽑은 단어를 그대로 준다.
 * 화면 이름은 여기 한 곳에서 정한다. 뜻을 확인하지 못한 값(Country · Direct 등)은 옮기지 않고 원래 단어로 보인다.
 */
export const ownerTypeNames = {
  Corporation: '법인',
  Partnership: '합명회사',
  'Sole Proprietorship': '개인사업자',
  Individual: '개인',
};

export const ALL_OWNER_TYPES = 'ALL';
export const OTHER_OWNER_TYPE = 'OTHER';

const known = type => typeof type === 'string' && Object.hasOwn(ownerTypeNames, type);

/** 필터가 쓰는 값. 네 유형은 그대로, 그 밖의 값과 유형 없음은 OTHER다(서버의 ownerTypes와 같다). */
export const ownerTypeGroup = type => (known(type) ? type : OTHER_OWNER_TYPE);

/** 화면 이름. 유형을 싣지 않는 출처(Sample 원장 등, undefined)는 빈 문자열이라 태그를 그리지 않는다. */
export function ownerTypeLabel(type) {
  if (type === undefined) return '';
  if (type === null || type === '') return '유형 없음';
  return known(type) ? ownerTypeNames[type] : `기타 · ${type}`;
}

export const ownerTypeOptions = [
  { value: ALL_OWNER_TYPES, label: '전체 유형' },
  ...Object.entries(ownerTypeNames).map(([value, label]) => ({ value, label })),
  { value: OTHER_OWNER_TYPE, label: '기타' },
];

/** 고른 필터 값 → 서버 조건. 전체면 조건을 보내지 않는다. */
export const ownerTypeCondition = choice => (choice && choice !== ALL_OWNER_TYPES ? [choice] : undefined);

/** 이 유형이 고른 필터에 드는지. 유형을 모르는 줄(undefined)은 거르지 않는다. */
export const matchesOwnerType = (type, choice) => !choice || choice === ALL_OWNER_TYPES || type === undefined
  || ownerTypeGroup(type) === choice;
