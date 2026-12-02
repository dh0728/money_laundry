// Episode로 보낸 Alert는 소속 Episode를 따라간다. 열려 있는 Episode의 Alert가 처리 완료·판정 전으로 보이면 안 된다.
// 열려 있으면 처리 중, 종결됐으면 처리 완료다. 대시보드 업무 현황과 미리보기 묶기가 같은 규칙을 쓴다.
export const episodeFollowedStatus = episode => episode.open ? '처리 중' : '처리 완료';
