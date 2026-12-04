// 룰 번호(RULE-001). 주소의 룰 번호를 알아볼 때 쓴다.
export const RULE_ID_PATTERN = /^RULE-\d{3,}$/
export const isRuleId = (value: unknown): value is string => typeof value === 'string' && RULE_ID_PATTERN.test(value)
