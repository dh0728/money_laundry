-- 룰 씨앗. THEN 이 "Alert 생성"인 룰의 운영 적중(LIVE)의 근거 거래를 모델 씨앗과 함께 Alert 생성의 씨앗으로 쓴다.
-- 분석이 ALERTS 단계에 들어가 룰 일일 실행이 끝난 뒤, 그 분석이 쓸 룰 씨앗을 run 에 한 번 적어 둔다.
-- 단계가 다시 돌아도 바꾸지 않는다. 워커는 rules 스키마를 읽지 못하므로 값을 복사해 둔다.
--   rule_seeds  { "seeds": { "<tx_id>": [룰 버전 번호, …], … }, "skippedVersionIds": [룰 버전 번호, …] }
--               seeds 는 이 분석과 그 앞 분석들이 만든 적중의 근거 거래이고, 값은 그 거래를 고른 룰 버전들이다.
--               skippedVersionIds 는 근거 거래가 너무 많아(app.rules.alert-seed-limit) 이번 분석에서 씨앗으로 쓰지 않은 버전이다
--   NULL        아직 적지 않았다(이 열이 생기기 전의 run 포함). 워커는 룰 씨앗이 없는 것으로 본다
ALTER TABLE analysis.runs
 ADD COLUMN rule_seeds JSONB
 CONSTRAINT runs_rule_seeds CHECK(rule_seeds IS NULL OR jsonb_typeof(rule_seeds->'seeds')='object');

-- Alert 생성기가 읽는 유일한 창구(V2)에 적중의 거래 기준일과 적중을 만든 분석의 입력 순번을 더한다.
-- "이 분석까지의 적중" 과 "최근 것만" 을 고르는 데 쓴다. 앞의 세 열은 그대로다.
CREATE OR REPLACE VIEW rules.alert_seeds AS
 SELECT e.run_id,ht.tx_id,h.version_id,h.hit_date,r.input_seq
 FROM rules.hits h
 JOIN rules.executions e ON e.execution_id=h.execution_id AND e.status='COMPLETED'
 JOIN analysis.runs r ON r.run_id=e.run_id
 JOIN rules.hit_transactions ht ON ht.hit_id=h.hit_id
 WHERE h.mode='LIVE' AND h.creates_alert;
