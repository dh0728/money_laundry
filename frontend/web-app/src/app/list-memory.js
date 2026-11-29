// 목록(Alert · Episode)에서 상세로 갔다가 같은 목록 · 같은 조건으로 돌아오면 카드 '더 보기'로 펼친 수를 그대로 보여 준다
// (검수 체크리스트 19번). 키는 layout이 화면을 그리기 전에 정하고, 목록이 아닌 화면은 빈 키라 기억하지 않는다.
// 이 탭에서만 기억한다(새로고침하면 처음부터).

let currentKey = '';
const limitsByKey = new Map();

export const setListMemoryKey = key => { currentKey = key ?? ''; };
export const listMemoryKey = () => currentKey;
export const rememberedListLimits = key => (key ? limitsByKey.get(key) : undefined);
export function rememberListLimits(key, limits) {
  if (key) limitsByKey.set(key, limits);
}
