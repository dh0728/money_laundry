-- Alert 생성 설정. 씨앗(모델 · 룰이 고른 거래)을 Alert 로 묶는 방식과 그 값이다.
-- 한 줄 = 설정 하나. 초안(DRAFT)일 때만 고치고, 적용하면 ACTIVE 가 되며 앞의 ACTIVE 는 RETIRED 가 된다.
-- ACTIVE 는 늘 한 줄이고 DRAFT 는 한 줄까지다.
--   method         ALGORITHM = Alert 생성 알고리즘(worker/alerts/block_graph.py), SIMPLE_LINK = 단순 계좌 연결
--   params         화면에서 바꿀 수 있는 값. 키와 단위는 워커 정책의 필드 그대로다(시간은 마이크로초).
--                  어떤 값을 어느 범위로 바꿀 수 있는지는 resources/rules/alert-settings.json 이 정한다
--   policy_version 이 설정으로 만든 Alert 의 근거에 남는 정책 이름. 값이 기본값과 같으면 block-pin-3,
--                  다르면 alg-<지문 앞 12자> · simple-<지문 앞 12자>. 지문은 키 순서를 고정한 {method,params} 의 SHA-256 이다.
--                  정책 이름이 다른 Alert 는 동결되어 이어 자라지 않는다
-- 워커가 이 설정을 읽는 것(분석 run 에 고정)은 다음 마이그레이션에서 한다. 여기서는 저장과 이력만 둔다.
CREATE TABLE rules.alert_settings (
 setting_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 method TEXT NOT NULL CHECK(method IN ('ALGORITHM','SIMPLE_LINK')),
 params JSONB NOT NULL CHECK(jsonb_typeof(params)='object'),
 policy_version TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('DRAFT','ACTIVE','RETIRED')),
 -- 초안을 마지막으로 저장한 사람과 시각. 처음부터 있는 기본값 줄은 사람이 없다.
 author_id BIGINT REFERENCES core.users, saved_at TIMESTAMPTZ NOT NULL,
 -- 적용한 사유 · 사람 · 시각. 초안은 비어 있고, 기본값 줄은 사유와 사람이 없다.
 comment TEXT NOT NULL DEFAULT '',
 applied_by BIGINT REFERENCES core.users, applied_at TIMESTAMPTZ,
 retired_at TIMESTAMPTZ,
 CHECK((status='DRAFT')=(applied_at IS NULL)),
 CHECK((status='RETIRED')=(retired_at IS NOT NULL))
);
-- 적용 중인 설정 1개, 초안 1개까지.
CREATE UNIQUE INDEX alert_settings_current ON rules.alert_settings(status) WHERE status IN ('ACTIVE','DRAFT');
CREATE INDEX alert_settings_history ON rules.alert_settings(retired_at DESC,setting_id DESC) WHERE status='RETIRED';

-- 기본값: 지금까지 워커에 고정돼 있던 정책(block-pin-3)과 같은 값. 시간 = 시간 수 × 3,600,000,000.
INSERT INTO rules.alert_settings(method,params,policy_version,status,saved_at,applied_at) VALUES ('ALGORITHM','{
 "core_max": 64,
 "span_max_us": 1209600000000,
 "hop_lag_us": 604800000000,
 "ratio_num": 4,
 "ratio_den": 5,
 "star_gap_us": 345600000000,
 "star_width_us": 691200000000,
 "star_min_counterparties": 2,
 "star_strong": 5,
 "relay_lead_us": 21600000000,
 "relay_window_us": 432000000000,
 "hub_min_activity": 512,
 "hub_window_us": 259200000000,
 "hub_max_seed_share_percent": 20,
 "context_score_min": 0.01,
 "context_max": 200
}'::jsonb,'block-pin-3','ACTIVE',now(),now());
