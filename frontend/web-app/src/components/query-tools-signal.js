import { useEffect } from 'react';

// 조회 도구 줄(query-controls)이 화면에서 읽는 자리가 생기거나, 사라지거나, 바뀌었다는 신호.
// 도구 줄이 읽는 자리는 세 가지다: 대시보드 정렬 버튼 자리, 표 제목 줄(조건 태그 자리·도구 자리), 정렬 가능한 표 머리 칸.
// 이 자리를 그리는 쪽만 신호를 보내고, 도구 줄은 신호를 받아 다음 그리기 때 한 번 맞춘다.
// 도구 줄은 신호를 보내지 않으므로, 도구 줄이 자기 버튼을 고쳐도 다시 맞추기가 이어지지 않는다.
const changed = 'aml:query-tools-changed';

export function notifyQueryTools() {
  document.dispatchEvent(new Event(changed));
}

/** listener 를 신호에 건다. signal(AbortSignal)이 끝나면 풀린다. */
export function onQueryToolsChange(listener, signal) {
  document.addEventListener(changed, listener, { signal });
}

/** 이 부품이 붙을 때, state 가 바뀔 때, 떨어질 때 도구 줄에 알린다. state 는 도구 줄이 읽는 값을 대표하는 원시값이다. */
export function useQueryToolsNotice(state) {
  useEffect(() => { notifyQueryTools(); return notifyQueryTools; }, [state]);
}
