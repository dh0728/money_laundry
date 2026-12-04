-- 분석 run 에 Alert 생성 설정을 고정한다. 분석이 ALERTS 단계에 들어갈 때 그때 적용 중인 설정(rules.alert_settings 의 ACTIVE)을
-- 한 번 적어 두고, 단계가 다시 돌거나 그 사이 설정이 바뀌어도 바꾸지 않는다. 한 분석은 처음부터 끝까지 한 설정으로 Alert 를 만든다.
--   alert_setting_id 고정한 설정
--   alert_policy     워커가 읽는 사본 { method, policyVersion, params }. 워커는 rules 스키마를 읽지 못하므로 값을 복사해 둔다.
--                    params 의 키와 단위는 워커 정책의 필드 그대로다
-- 둘 다 NULL 인 run 은 이 열이 생기기 전의 run 이다. 워커는 코드에 있는 기본 정책(block-pin-3)을 쓴다.
ALTER TABLE analysis.runs
 ADD COLUMN alert_setting_id BIGINT REFERENCES rules.alert_settings,
 ADD COLUMN alert_policy JSONB,
 ADD CONSTRAINT runs_alert_setting CHECK((alert_setting_id IS NULL)=(alert_policy IS NULL));
