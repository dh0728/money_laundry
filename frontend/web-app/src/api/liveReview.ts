import { getJson } from './common'

/** 담당자 고르기에 쓰는 직원 목록. */
export const fetchReviewUsers = () => getJson<{ id: number; name: string; role: string }[]>('/api/v1/demo/users')
