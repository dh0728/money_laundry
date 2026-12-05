-- 바쁜 계좌 후보. 룰 엔진은 실행마다 바쁜 계좌(어느 구간에서든 같은 방향 거래가 기준 건수를 넘는 계좌)를 구한다.
-- 그 첫 단계인 후보(방향별 전체 건수가 기준을 넘는 계좌)는 원장과 기준 건수만 따르는데, 세려면 인덱스 두 개를 통째로 읽어야 해서
-- 캐시에 없으면 몇 분이 걸린다. 한 번 센 것을 적어 두고 원장이나 기준이 바뀌었을 때만 다시 센다(RuleEvaluator.candidates).
-- 바쁜 계좌 자체는 적지 않는다. 검사 날짜에 따라 달라지고, 후보만 있으면 금방 센다.
--   side  0 = 보낸 쪽 건수가 기준을 넘는 계좌, 1 = 받은 쪽 건수가 기준을 넘는 계좌
-- core.accounts 를 참조하지 않는다. 계좌가 없어진 후보가 남아도 셀 거래가 없을 뿐이고, 시연 초기화의 TRUNCATE RESTRICT 에 걸리지 않는다.
CREATE TABLE rules.busy_candidates (
 side SMALLINT NOT NULL CHECK(side IN (0,1)),
 account_id BIGINT NOT NULL,
 PRIMARY KEY(side,account_id)
);

-- 후보를 어느 원장 · 어느 기준으로 셌는지. 한 줄뿐이고(없으면 아직 세지 않은 것), 지금 값과 하나라도 다르면 다시 센다.
--   busy_max        센 기준 건수(app.rules.busy.max-transactions)
--   ledger_tx_id    셀 때 원장의 마지막 tx_id (원장이 비었으면 0)
--   uploads         셀 때 끝난(COMPLETED) 업로드 수
--   last_upload_id  셀 때 끝난 업로드의 마지막 번호 (없으면 0)
CREATE TABLE rules.busy_candidate_state (
 id BOOLEAN PRIMARY KEY DEFAULT true CHECK(id),
 busy_max INTEGER NOT NULL,
 ledger_tx_id BIGINT NOT NULL,
 uploads BIGINT NOT NULL,
 last_upload_id BIGINT NOT NULL,
 refreshed_at TIMESTAMPTZ NOT NULL
);
