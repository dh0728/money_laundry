"""Delivered scoring code of the team's Multi-FraudGT 18-feature binary model, unchanged.

Code cells 1-9 of Multi_FraudGT_18종_전처리부터_추론.ipynb (2026-11-28 delivery, weights epoch 276):
input checks and duplicate merge, 18 features, cumulative graph, model and scoring. Only the
notebook's settings and example cells are left out. Do not edit; model.py adapts it to the server.
"""
import hashlib, json, math, os, time
from dataclasses import dataclass
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd
import torch
from torch import nn

# ── 18종 피처: 계좌 5종 + 거래 6종 + HGB 에서 쓰던 7종(11열) ──────────────────────────────
# 모델 입력의 열 자리는 학습 때의 V10 입력(계좌 19열, 거래 숫자 14열)을 그대로 쓴다. 18종에 없는 열은 0 이다(학습 때도 0 으로 가렸다).
NODE_NAMES = ['log_out_count', 'log_in_count', 'log_out_neighbors', 'log_in_neighbors', 'log_self_count', 'log_reciprocal_neighbors',
              'mean_paid_currency_z', 'paid_outlier_fraction', 'log_currency_count', 'log_active_days', 'type_Corporation', 'type_Partnership',
              'type_Sole Proprietorship', 'type_Individual', 'type_Country', 'type_Direct', 'log_entity_observed_accounts',
              'log_entity_out_diversity', 'log_entity_in_diversity']
NUMERIC_EDGE_NAMES = ['pair_prior_count', 'pair_gap_minutes', 'pair_count_1h', 'sender_gap_minutes', 'sender_count_1h', 'receiver_gap_minutes',
                      'receiver_count_1h', 'paid_currency_z', 'reverse_history_count', 'pair_age_at_day_start', 'same_known_country',
                      'both_countries_known', 'same_currency', 'is_self_transfer']
FORMAT_NAMES = ['ACH', 'Bitcoin', 'Cash', 'Cheque', 'Credit Card', 'Reinvestment', 'Wire', 'Unknown']
NODE_KEEP = ['log_out_neighbors', 'log_in_neighbors', 'log_reciprocal_neighbors', 'log_entity_observed_accounts', 'log_entity_out_diversity']
EDGE_KEEP = ['pair_prior_count', 'pair_gap_minutes', 'receiver_gap_minutes', 'paid_currency_z', 'reverse_history_count', 'pair_age_at_day_start']
X7_FLOAT = ['minute_receiver_vs_prior_hour', 'src_day_ccy_flow_balance', 'dst_day_ccy_flow_balance', 'src_day_ccy_rate_vs_prior',
            'dst_day_ccy_rate_vs_prior', 'src_prior_ccy_amount_vs_mean', 'dst_prior_ccy_amount_vs_mean', 'src_day_ccy_log_matching_in_amount']
X7_BITS = ['src_prior_ccy_amount_seen', 'dst_prior_ccy_amount_seen', 'pair_amount_seen_before_day']
NODE_MASK = np.array([n in NODE_KEEP for n in NODE_NAMES], np.float32)
NUMERIC_MASK = np.array([n in EDGE_KEEP for n in NUMERIC_EDGE_NAMES], np.float32)


def sha256(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def sigmoid(logit):
    return 1.0 / (1.0 + np.exp(-np.asarray(logit, np.float64)))


TX_COLUMNS = ['edge_id', 'ts', 'src', 'dst', 'paid', 'received', 'payment_currency', 'receiving_currency', 'payment_format']
KYC_COLUMNS = ['node_id', 'entity_id']
DEDUP_KEY = 'ts, src, dst, paid, received, payment_currency, receiving_currency, payment_format'


def q(value):
    """SQL 문자열 리터럴."""
    return "'" + str(value).replace("'", "''") + "'"


def open_history(transactions, kyc, end_date=None, threads=2, memory_limit='4GB', temp_dir=None):
    """거래·KYC 표를 읽어 검사하고, 학습 때와 같은 규칙으로 중복 관측을 하나로 줄인다.

    - end_date(포함)까지의 거래만 쓴다. 그 뒤 거래는 그래프·피처 어디에도 들어가지 않는다.
    - 중복: 시각·송신·수신·금액 2개·통화 2개·결제방식이 모두 같은 거래는 edge_id 가 가장 작은 하나만 남긴다(라벨은 보지 않는다).
    만드는 표: tx(i = edge_id 순서 0..), nodes(n = node_id 순서 0..), tx_n(i, s, d, minute), kyc(node_id, entity_id), dup_map(원래 edge_id → 남긴 edge_id)
    """
    con = duckdb.connect()
    con.execute(f"SET threads={int(threads)}")
    con.execute(f"SET memory_limit={q(memory_limit)}")
    con.execute("SET preserve_insertion_order=true")
    if temp_dir is not None:
        Path(temp_dir).mkdir(parents=True, exist_ok=True)
        con.execute(f"SET temp_directory={q(temp_dir)}")
    con.execute(f"CREATE VIEW raw_tx AS SELECT * FROM read_parquet({q(transactions)})")
    con.execute(f"CREATE VIEW raw_kyc AS SELECT * FROM read_parquet({q(kyc)})")
    for table, columns in (('raw_tx', TX_COLUMNS), ('raw_kyc', KYC_COLUMNS)):
        have = {r[0] for r in con.execute(f'DESCRIBE {table}').fetchall()}
        if missing := set(columns) - have:
            raise ValueError(f'{table}: 필요한 열이 없다 {sorted(missing)}')
    types = {r[0]: r[1] for r in con.execute('DESCRIBE raw_tx').fetchall()}
    if not types['ts'].startswith('TIMESTAMP') or 'TIME ZONE' in types['ts']:
        raise ValueError('ts 는 시간대 없는 TIMESTAMP 여야 한다(원천 달력 기준, 분 단위)')
    for name in ('edge_id', 'src', 'dst'):
        if types[name] not in ('BIGINT', 'INTEGER', 'SMALLINT', 'TINYINT', 'UBIGINT', 'UINTEGER'):
            raise ValueError(f'{name} 는 정수 열이어야 한다')
    bad = con.execute("""SELECT count(*) FROM raw_tx WHERE edge_id IS NULL OR src IS NULL OR dst IS NULL OR ts IS NULL
        OR paid IS NULL OR received IS NULL OR payment_currency IS NULL OR receiving_currency IS NULL
        OR edge_id < 0 OR src < 0 OR dst < 0 OR edge_id > 2147483647 OR src > 2147483647 OR dst > 2147483647
        OR NOT isfinite(paid::DOUBLE) OR NOT isfinite(received::DOUBLE) OR paid < 0 OR received < 0""").fetchone()[0]
    if bad:
        raise ValueError(f'필수 값이 비었거나 범위를 벗어난 거래가 {bad}건 있다(ID 는 0 이상 2^31 미만)')
    if con.execute('SELECT count(*) - count(DISTINCT edge_id) FROM raw_tx').fetchone()[0]:
        raise ValueError('edge_id 가 겹친다')
    if con.execute("SELECT count(*) FROM raw_tx WHERE ts <> date_trunc('minute', ts)").fetchone()[0]:
        raise ValueError('ts 는 분 단위여야 한다(초 이하 값이 있으면 학습 때의 시간 창 피처와 달라진다)')
    if con.execute('SELECT count(*) - count(DISTINCT node_id) FROM raw_kyc').fetchone()[0]:
        raise ValueError('KYC 의 node_id 가 겹친다')
    missing = con.execute('SELECT count(*) FROM (SELECT src AS node_id FROM raw_tx UNION SELECT dst FROM raw_tx) ANTI JOIN raw_kyc USING (node_id)').fetchone()[0]
    if missing:
        raise ValueError(f'KYC 에 없는 계좌가 {missing}개 있다(소유주 피처에 필요하다)')
    cut = '' if end_date is None else f'WHERE ts < (DATE {q(end_date)} + INTERVAL 1 DAY)'
    con.execute(f"""CREATE TABLE dup_map AS SELECT edge_id, min(edge_id) OVER (PARTITION BY {DEDUP_KEY}) AS kept_edge_id FROM raw_tx {cut}""")
    con.execute('CREATE TABLE tx0 AS SELECT r.* FROM raw_tx r JOIN dup_map m ON m.edge_id = r.edge_id AND m.kept_edge_id = r.edge_id')
    if not con.execute('SELECT count(*) FROM tx0').fetchone()[0]:
        raise ValueError('기간 안에 거래가 없다')
    origin = con.execute('SELECT min(ts)::DATE FROM tx0').fetchone()[0]
    con.execute(f"""CREATE TABLE tx AS SELECT (row_number() OVER (ORDER BY edge_id) - 1)::BIGINT AS i, edge_id::BIGINT AS edge_id, ts, ts::DATE AS day,
        date_diff('minute', TIMESTAMP {q(origin)}, ts)::BIGINT AS minute, src::BIGINT AS src, dst::BIGINT AS dst,
        paid::DOUBLE AS paid, received::DOUBLE AS received, payment_currency, receiving_currency, payment_format FROM tx0 ORDER BY edge_id""")
    con.execute('DROP TABLE tx0')
    con.execute('CREATE TABLE kyc AS SELECT node_id::BIGINT AS node_id, entity_id FROM raw_kyc')
    con.execute('CREATE TABLE nodes AS SELECT (row_number() OVER (ORDER BY node_id) - 1)::BIGINT AS n, node_id FROM (SELECT src AS node_id FROM tx UNION SELECT dst FROM tx)')
    con.execute('''CREATE TABLE tx_n AS SELECT t.i, s.n AS s, d.n AS d, t.minute FROM tx t
        JOIN nodes s ON s.node_id = t.src JOIN nodes d ON d.node_id = t.dst ORDER BY t.i''')
    return con


def column(con, sql, name=None, dtype=None):
    """질의 결과의 한 열을 numpy 배열로."""
    result = con.execute(sql).fetchnumpy()
    values = np.asarray(result[name] if name else next(iter(result.values())))
    return values.astype(dtype) if dtype is not None else values


def gap_sql(last, end='t.ts'):
    """마지막 시각에서 기준 시각까지의 간격(분): 없으면 0, 있으면 ln(2 + 분)."""
    return f"CASE WHEN {last} IS NULL THEN 0 ELSE ln(2 + date_diff('minute', {last}, {end})) END"


def build_edge_features(con, currency_scale):
    """18종 중 거래 숫자 피처 6종과 포트 번호 2열.

    시간 기준(학습 때와 같다)
      pair_prior_count, pair_gap_minutes, receiver_gap_minutes : 그 거래 시각의 1분 전까지(같은 분의 다른 거래는 보지 않는다)
      reverse_history_count, pair_age_at_day_start             : 그 거래 날짜의 시작 전까지(전날까지)
      paid_currency_z                                           : 학습 구간 앞 7일로 고정한 통화별 금액 보정값(assets/currency_scale.parquet)
      포트 번호                                                 : 상대 계좌를 처음 거래한 순서(0부터). 수신 포트 = 받는 계좌 기준, 송신 포트 = 보내는 계좌 기준
    반환: (거래 수, 6) float32 — EDGE_KEEP 순서, (거래 수, 2) float32 — [수신 포트, 송신 포트]
    """
    con.execute(f'CREATE OR REPLACE VIEW scale AS SELECT * FROM read_parquet({q(currency_scale)})')
    con.execute('''CREATE OR REPLACE TABLE win AS SELECT edge_id,
        count(*) OVER pair_all AS pair_count, max(ts) OVER pair_all AS pair_last, max(ts) OVER receiver_all AS receiver_last
        FROM tx WINDOW
        pair_all AS (PARTITION BY src, dst ORDER BY ts RANGE BETWEEN UNBOUNDED PRECEDING AND INTERVAL 1 MINUTE PRECEDING),
        receiver_all AS (PARTITION BY dst ORDER BY ts RANGE BETWEEN UNBOUNDED PRECEDING AND INTERVAL 1 MINUTE PRECEDING)''')
    con.execute('''CREATE OR REPLACE TABLE pair_days AS SELECT src, dst, day, max(ts) AS last_ts,
        sum(count(*)) OVER (PARTITION BY src, dst ORDER BY day) AS cumulative FROM tx GROUP BY src, dst, day''')
    con.execute('''CREATE OR REPLACE TABLE hist AS SELECT t.edge_id, p.last_ts AS pair_last_day, coalesce(r.cumulative, 0) AS reverse_count FROM tx t
        ASOF LEFT JOIN pair_days p ON t.src = p.src AND t.dst = p.dst AND t.day > p.day
        ASOF LEFT JOIN pair_days r ON t.src = r.dst AND t.dst = r.src AND t.day > r.day''')
    expressions = {
        'pair_prior_count': 'ln(1 + w.pair_count)',
        'pair_gap_minutes': gap_sql('w.pair_last'),
        'receiver_gap_minutes': gap_sql('w.receiver_last'),
        'paid_currency_z': 'CASE WHEN c.currency IS NULL THEN 0 ELSE greatest(-8, least(8, (ln(1 + t.paid / c.scale) - c.med) / c.iqr)) END',
        'reverse_history_count': 'ln(1 + h.reverse_count)',
        'pair_age_at_day_start': gap_sql('h.pair_last_day', 't.day::TIMESTAMP'),
    }
    assert list(expressions) == EDGE_KEEP
    select = ', '.join(f'({v})::FLOAT AS {k}' for k, v in expressions.items())
    con.execute(f'''CREATE OR REPLACE TABLE edge_num AS SELECT t.i, {select} FROM tx t JOIN win w USING (edge_id) JOIN hist h USING (edge_id)
        LEFT JOIN scale c ON c.currency = t.payment_currency ORDER BY t.i''')
    con.execute('''CREATE OR REPLACE TABLE first_pair AS SELECT src, dst, min(ts) AS first_ts, arg_min(edge_id, (ts, edge_id)) AS first_id FROM tx GROUP BY src, dst''')
    con.execute('''CREATE OR REPLACE TABLE ports AS SELECT src, dst,
        row_number() OVER (PARTITION BY dst ORDER BY first_ts, first_id) - 1 AS in_port,
        row_number() OVER (PARTITION BY src ORDER BY first_ts, first_id) - 1 AS out_port FROM first_pair''')
    n = con.execute('SELECT count(*) FROM tx').fetchone()[0]
    r = con.execute('SELECT * FROM edge_num ORDER BY i').fetchnumpy()
    assert len(r['i']) == n and (r['i'] == np.arange(n)).all()
    numeric = np.column_stack([np.asarray(r[k], np.float32) for k in EDGE_KEEP])
    p = con.execute('SELECT t.i, p.in_port, p.out_port FROM tx t JOIN ports p USING (src, dst) ORDER BY t.i').fetchnumpy()
    assert len(p['i']) == n
    ports = np.column_stack([np.asarray(p['in_port'], np.float32), np.asarray(p['out_port'], np.float32)])
    if not (np.isfinite(numeric).all() and np.isfinite(ports).all()):
        raise ValueError('거래 피처에 유한하지 않은 값이 있다')
    return numeric, ports


def build_x7(con):
    """HGB 에서 쓰던 7종(11열). 학습 때와 같은 식이다(패턴전용_피처정리_20261119/code/29_hgb_only_edges.py).

      minute_receiver_vs_prior_hour       ln(1 + 60 × 수신 계좌가 같은 분에 받은 건수(자기이체 제외)) − ln(1 + 직전 60분 동안 받은 건수)
      src/dst_day_ccy_flow_balance        그 계좌가 그날 그 통화로 받은 금액과 보낸 금액 중 작은 쪽 ÷ 큰 쪽
      src/dst_day_ccy_rate_vs_prior       ln(1 + 그날 건수) − ln(1 + 이전 날짜들의 하루 평균 건수)         (계좌·통화·방향별)
      src/dst_prior_ccy_amount_vs_mean    ln(1 + 이 금액 ÷ 이전 날짜들의 평균 금액)                        (계좌·통화·방향별)
      src_day_ccy_log_matching_in_amount  ln(1 + 송신 계좌가 그날 같은 통화로 같은 금액을 받은 건수)
      src/dst_prior_ccy_amount_seen       그 계좌가 이전 날짜에 같은 통화·같은 금액을 보낸(받은) 적이 있는가(0/1)
      pair_amount_seen_before_day         같은 쌍이 이전 날짜에 같은 통화·같은 금액을 보낸 적이 있는가(0/1)
    '그날' 값은 그날 마감 기준이다(그날 뒤에 일어난 거래까지 포함한다).
    학습 때 실수 8열은 float16 으로 저장해 썼으므로 여기서도 float16 으로 반올림한다.
    반환: (거래 수, 8) float32, (거래 수, 3) float32
    """
    con.execute('''CREATE OR REPLACE TABLE xb AS SELECT i, minute AS m, minute // 1440 AS di, src, dst, paid, received,
        payment_currency AS pc, receiving_currency AS rc FROM tx''')
    con.execute('''CREATE OR REPLACE TABLE f_minute AS SELECT i, (ln(1 + 60 * mn) - ln(1 + h1))::FLOAT AS minute_receiver_vs_prior_hour FROM (
        SELECT i, count(*) OVER h1 AS h1, count(*) FILTER (WHERE src <> dst) OVER mn AS mn FROM xb
        WINDOW h1 AS (PARTITION BY dst ORDER BY m RANGE BETWEEN 60 PRECEDING AND 1 PRECEDING),
               mn AS (PARTITION BY dst ORDER BY m RANGE BETWEEN CURRENT ROW AND CURRENT ROW))''')
    con.execute('''CREATE OR REPLACE TABLE accy_cum AS WITH g AS (SELECT role, a, c, di, count(*) n, sum(amt) s
        FROM (SELECT 0 AS role, src AS a, pc AS c, di, paid AS amt FROM xb UNION ALL SELECT 1, dst, rc, di, received FROM xb) GROUP BY ALL)
        SELECT role, a, c, di, n, s, coalesce(sum(n) OVER w, 0) AS n_prior, coalesce(sum(s) OVER w, 0) AS s_prior, min(di) OVER (PARTITION BY role, a, c) AS first_di
        FROM g WINDOW w AS (PARTITION BY role, a, c ORDER BY di ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)''')
    bal = lambda a, b: f'CASE WHEN greatest({a}, {b}) > 0 THEN least({a}, {b}) / greatest({a}, {b}) ELSE 0 END'
    rate = lambda t: f'ln(1 + {t}.n) - ln(1 + CASE WHEN {t}.n_prior > 0 THEN {t}.n_prior / greatest(k.di - {t}.first_di, 1) ELSE 0 END)'
    vs_mean = lambda t, amt: f'CASE WHEN {t}.n_prior > 0 AND {t}.s_prior > 0 THEN ln(1 + {amt} / ({t}.s_prior / {t}.n_prior)) ELSE 0 END'
    con.execute(f'''CREATE OR REPLACE TABLE f_src AS SELECT k.i, ({bal('coalesce(x.s, 0)', 'o.s')})::FLOAT AS src_day_ccy_flow_balance,
        ({rate('o')})::FLOAT AS src_day_ccy_rate_vs_prior, ({vs_mean('o', 'k.paid')})::FLOAT AS src_prior_ccy_amount_vs_mean
        FROM xb k JOIN (SELECT * FROM accy_cum WHERE role = 0) o ON o.a = k.src AND o.c = k.pc AND o.di = k.di
        LEFT JOIN (SELECT a, c, di, s FROM accy_cum WHERE role = 1) x ON x.a = k.src AND x.c = k.pc AND x.di = k.di''')
    con.execute(f'''CREATE OR REPLACE TABLE f_dst AS SELECT k.i, ({bal('o.s', 'coalesce(x.s, 0)')})::FLOAT AS dst_day_ccy_flow_balance,
        ({rate('o')})::FLOAT AS dst_day_ccy_rate_vs_prior, ({vs_mean('o', 'k.received')})::FLOAT AS dst_prior_ccy_amount_vs_mean
        FROM xb k JOIN (SELECT * FROM accy_cum WHERE role = 1) o ON o.a = k.dst AND o.c = k.rc AND o.di = k.di
        LEFT JOIN (SELECT a, c, di, s FROM accy_cum WHERE role = 0) x ON x.a = k.dst AND x.c = k.rc AND x.di = k.di''')
    con.execute('''CREATE OR REPLACE TABLE f_match AS WITH g AS (SELECT dst AS a, rc AS c, received AS amt, di, count(*) n FROM xb GROUP BY ALL)
        SELECT k.i, ln(1 + coalesce(g.n, 0))::FLOAT AS src_day_ccy_log_matching_in_amount
        FROM xb k LEFT JOIN g ON g.a = k.src AND g.c = k.pc AND g.amt = k.paid AND g.di = k.di''')
    con.execute('''CREATE OR REPLACE TABLE f_bits AS SELECT i,
        (min(di) OVER (PARTITION BY src, pc, paid) < di)::FLOAT AS src_prior_ccy_amount_seen,
        (min(di) OVER (PARTITION BY dst, rc, received) < di)::FLOAT AS dst_prior_ccy_amount_seen,
        (min(di) OVER (PARTITION BY src, dst, pc, paid) < di)::FLOAT AS pair_amount_seen_before_day FROM xb''')
    n = con.execute('SELECT count(*) FROM tx').fetchone()[0]
    r = con.execute('''SELECT * FROM f_minute JOIN f_src USING (i) JOIN f_dst USING (i) JOIN f_match USING (i) JOIN f_bits USING (i) ORDER BY i''').fetchnumpy()
    assert len(r['i']) == n and (r['i'] == np.arange(n)).all(), '7종 계산에서 거래가 늘거나 줄었다'
    floats = np.column_stack([np.asarray(r[k], np.float32) for k in X7_FLOAT]).astype(np.float16).astype(np.float32)
    bits = np.column_stack([np.asarray(r[k], np.float32) for k in X7_BITS])
    if not (np.isfinite(floats).all() and np.isfinite(bits).all()):
        raise ValueError('7종 값에 유한하지 않은 값이 있다(float16 범위를 넘었을 수 있다)')
    return floats, bits


def node_features_at(con, day):
    """그날 마감(day 포함)까지의 거래로 계좌 피처 5종을 계산해 계좌 19열 자리에 넣는다(나머지 14열은 0).

      log_out_neighbors            ln(1 + 보낸 적 있는 상대 계좌 수)
      log_in_neighbors             ln(1 + 받은 적 있는 상대 계좌 수)
      log_reciprocal_neighbors     ln(1 + 서로 주고받은 상대 계좌 수, 자기 자신 제외)
      log_entity_observed_accounts ln(1 + 같은 소유주(entity_id)의 계좌 중 그날까지 거래가 있었던 계좌 수)
      log_entity_out_diversity     ln(1 + 같은 소유주의 계좌들이 보낸 상대 소유주 수)
    그날까지 거래가 없는 계좌는 19열 모두 0. entity_id 가 없는 계좌는 소유주 피처 2종이 0.
    반환: (계좌 수, 19) float32, 행 = nodes.n
    """
    n_nodes = con.execute('SELECT count(*) FROM nodes').fetchone()[0]
    r = con.execute(f'''WITH pairs AS (SELECT DISTINCT src, dst FROM tx WHERE day <= DATE {q(day)}),
        active AS (SELECT src AS node_id FROM pairs UNION SELECT dst FROM pairs),
        outn AS (SELECT src AS node_id, count(*) AS v FROM pairs GROUP BY src),
        inn AS (SELECT dst AS node_id, count(*) AS v FROM pairs GROUP BY dst),
        rec AS (SELECT a.src AS node_id, count(*) AS v FROM pairs a JOIN pairs b ON a.src = b.dst AND a.dst = b.src WHERE a.src <> a.dst GROUP BY a.src),
        own AS (SELECT k.entity_id, count(*) AS v FROM active a JOIN kyc k USING (node_id) WHERE k.entity_id IS NOT NULL GROUP BY k.entity_id),
        opairs AS (SELECT DISTINCT s.entity_id AS so, d.entity_id AS dd FROM pairs p JOIN kyc s ON s.node_id = p.src JOIN kyc d ON d.node_id = p.dst
                   WHERE s.entity_id IS NOT NULL AND d.entity_id IS NOT NULL),
        oout AS (SELECT so AS entity_id, count(*) AS v FROM opairs GROUP BY so)
        SELECT n.n, ln(1 + coalesce(o.v, 0))::FLOAT AS log_out_neighbors, ln(1 + coalesce(i.v, 0))::FLOAT AS log_in_neighbors,
            ln(1 + coalesce(r.v, 0))::FLOAT AS log_reciprocal_neighbors,
            ln(1 + coalesce(w.v, 0))::FLOAT AS log_entity_observed_accounts, ln(1 + coalesce(x.v, 0))::FLOAT AS log_entity_out_diversity
        FROM active a JOIN nodes n USING (node_id) JOIN kyc k USING (node_id)
        LEFT JOIN outn o USING (node_id) LEFT JOIN inn i USING (node_id) LEFT JOIN rec r USING (node_id)
        LEFT JOIN own w ON w.entity_id = k.entity_id LEFT JOIN oout x ON x.entity_id = k.entity_id''').fetchnumpy()
    x = np.zeros((n_nodes, len(NODE_NAMES)), np.float32)
    rows = np.asarray(r['n'], np.int64)
    for name in NODE_KEEP:
        x[rows, NODE_NAMES.index(name)] = np.asarray(r[name], np.float32)
    return x


@dataclass
class Prepared:
    """전처리 결과. 거래 배열의 행 번호 i 는 edge_id 오름차순이고, 계좌 번호는 node_id 오름차순 0.. 이다."""
    con: object
    edge_id: np.ndarray      # (거래 수,) 원래 edge_id
    day: np.ndarray          # (거래 수,) 날짜 datetime64[D]
    src: np.ndarray          # (거래 수,) 송신 계좌 번호
    dst: np.ndarray          # (거래 수,) 수신 계좌 번호
    minute: np.ndarray       # (거래 수,) 첫 날짜 0시부터의 분
    numeric: np.ndarray      # (거래 수, 6) EDGE_KEEP
    ports: np.ndarray        # (거래 수, 2) 수신 포트, 송신 포트
    x7f: np.ndarray          # (거래 수, 8) X7_FLOAT (float16 반올림)
    x7b: np.ndarray          # (거래 수, 3) X7_BITS
    n_nodes: int
    origin: str

    def numeric14(self, rows):
        """V10 거래 숫자 14열 자리에 6종을 넣는다(나머지 0)."""
        out = np.zeros((len(rows), len(NUMERIC_EDGE_NAMES)), np.float32)
        out[:, [NUMERIC_EDGE_NAMES.index(n) for n in EDGE_KEEP]] = self.numeric[rows]
        return out

    def targets(self, start, end, edge_ids=None):
        """채점할 거래의 행 번호(날짜, edge_id 순). edge_ids 를 주면 그 거래만(중복으로 합쳐진 거래는 남긴 거래로 바꾼다)."""
        if edge_ids is None:
            lo, hi = np.datetime64(start, 'D'), np.datetime64(end, 'D')
            rows = np.flatnonzero((self.day >= lo) & (self.day <= hi))
        else:
            self.con.register('wanted', pd.DataFrame({'edge_id': np.asarray(edge_ids, np.int64)}))
            kept = column(self.con, 'SELECT DISTINCT m.kept_edge_id FROM wanted w JOIN dup_map m USING (edge_id)', dtype=np.int64)
            rows = np.searchsorted(self.edge_id, kept)
            if len(kept) == 0:
                raise ValueError('요청한 거래가 기간 안에 없다')
        return rows[np.lexsort((self.edge_id[rows], self.day[rows]))]

    def expand_duplicates(self, scores):
        """남긴 거래의 점수를 중복으로 합쳐진 원래 거래에도 붙인다. scores: edge_id 열이 있는 DataFrame."""
        self.con.register('scored', scores)
        return self.con.execute('''SELECT m.edge_id, s.* EXCLUDE (edge_id), (m.edge_id <> m.kept_edge_id) AS merged_duplicate
            FROM scored s JOIN dup_map m ON m.kept_edge_id = s.edge_id ORDER BY m.edge_id''').df()


def prepare(transactions, kyc, currency_scale, end_date=None, threads=2, memory_limit='4GB', temp_dir=None, log=print):
    """거래·KYC 표 → 18종 피처(거래 쪽)와 그래프 배열. 계좌 피처는 날짜마다 node_features_at 으로 따로 계산한다."""
    t0 = time.time()
    con = open_history(transactions, kyc, end_date, threads, memory_limit, temp_dir)
    n = con.execute('SELECT count(*) FROM tx').fetchone()[0]
    log(f'거래 {n:,}건(중복 정리 뒤), 계좌 {con.execute("SELECT count(*) FROM nodes").fetchone()[0]:,}개 — {time.time() - t0:.1f}초')
    numeric, ports = build_edge_features(con, currency_scale)
    log(f'거래 피처 6종·포트 — {time.time() - t0:.1f}초')
    x7f, x7b = build_x7(con)
    log(f'HGB 에서 쓰던 7종(11열) — {time.time() - t0:.1f}초')
    r = con.execute('SELECT t.i, t.edge_id, t.day, x.s, x.d, x.minute FROM tx t JOIN tx_n x USING (i) ORDER BY t.i').fetchnumpy()
    assert (r['i'] == np.arange(n)).all()
    origin = str(con.execute('SELECT min(day) FROM tx').fetchone()[0])
    return Prepared(con, np.asarray(r['edge_id'], np.int64), np.asarray(r['day']).astype('datetime64[D]'),
                    np.asarray(r['s'], np.int64), np.asarray(r['d'], np.int64), np.asarray(r['minute'], np.int64),
                    numeric, ports, x7f, x7b, int(con.execute('SELECT count(*) FROM nodes').fetchone()[0]), origin)


from torch_geometric.data import HeteroData
from torch_geometric.loader import LinkNeighborLoader

FORWARD = ('node', 'to', 'node')        # 보낸 계좌 → 받은 계좌
REVERSE = ('node', 'rev_to', 'node')    # 받은 계좌 → 보낸 계좌(Multi-FraudGT 의 역방향 관계)
FGT_EDGE_COLUMNS = NUMERIC_EDGE_NAMES + [f'format_{n}' for n in FORMAT_NAMES] + X7_FLOAT + X7_BITS   # 33열. 포트는 관계마다 1열씩 모델 안에서 붙는다


def fgt_edge_input(p, rows):
    """Multi-FraudGT 거래 입력 33열: 숫자 14(18종 6열 외 0) + 결제방식 8(0, 18종에서 뺌) + 7종 11."""
    rows = np.asarray(rows, np.int64)
    return np.ascontiguousarray(np.column_stack([p.numeric14(rows), np.zeros((len(rows), len(FORMAT_NAMES)), np.float32),
                                                 p.x7f[rows], p.x7b[rows]]), dtype=np.float32)


def build_fgt_graph(p, node_x):
    """누적 그래프(context_end 까지의 모든 거래). 관계 2개(정방향·역방향), 계좌별로 (분, edge_id) 순서로 정렬해 둔다(CSC).
    학습 때의 기간 그래프(fgt_paper/fraudgt_lab/official_loader.py)와 같은 순서다. 반환: (HeteroData, 관계별 정렬 순서)"""
    graph = HeteroData(); graph['node'].x = torch.from_numpy(np.ascontiguousarray(node_x, np.float32))
    order = {}
    for relation, owner, peer in ((FORWARD, p.dst, p.src), (REVERSE, p.src, p.dst)):
        o = np.lexsort((p.edge_id, p.minute, owner)); order[relation] = o
        graph[relation].edge_index = torch.from_numpy(np.stack([peer[o], owner[o]]))
    return graph, order


from torch_geometric.utils import softmax as segment_softmax

# ── Multi-FraudGT 모델(학습 코드 fgt_paper/fraudgt_lab/models.py 를 그대로 옮김) ─────────────────────────────
EDGE_DIM = len(FGT_EDGE_COLUMNS)   # 33


@dataclass
class GraphBatch:
    node_features: torch.Tensor          # (계좌 수, 20) 계좌 19열 + 대상 표시(ego)
    edge_index: torch.Tensor             # (2, 거래 수) 정방향 거래 뒤에 역방향 거래
    edge_features: torch.Tensor          # (거래 수, 33)
    target_index: torch.Tensor           # (2, 대상 수)
    target_features: torch.Tensor        # (대상 수, 33)
    incoming: torch.Tensor               # (거래 수,) 정방향 관계인가
    outgoing: torch.Tensor               # (거래 수,) 역방향 관계인가
    target_edge_positions: torch.Tensor  # (대상 수,) all_targets 채점에서는 쓰지 않는다(-1)
    ports: torch.Tensor                  # (거래 수, 2) 수신 포트, 송신 포트
    target_ports: torch.Tensor           # (대상 수, 2)

    def to(self, device):
        return GraphBatch(**{k: v.to(device) for k, v in vars(self).items()})


class FraudGTBlock(nn.Module):
    """Sparse attention, attribute bias, gated values and updated edge embeddings."""

    def __init__(self, relations: int, hidden: int = 64, heads: int = 8, attention_dropout: float = 0.2):
        super().__init__()
        self.hidden = hidden
        self.heads = heads
        self.node_norm = nn.LayerNorm(hidden)
        self.node_ffn_norm = nn.LayerNorm(hidden)
        self.edge_norm = nn.ModuleList([nn.LayerNorm(hidden) for _ in range(relations)])
        self.query = nn.Linear(hidden, hidden)
        self.key = nn.Linear(hidden, hidden)
        self.value = nn.Linear(hidden, hidden)
        self.node_output = nn.Linear(hidden, hidden)
        self.edge_bias = nn.ModuleList([nn.Linear(hidden, hidden) for _ in range(relations)])
        self.edge_gate = nn.ModuleList([nn.Linear(hidden, hidden) for _ in range(relations)])
        self.edge_output = nn.ModuleList([nn.Linear(hidden, hidden) for _ in range(relations)])
        self.relation_keys = nn.Parameter(torch.empty(relations, heads, hidden // heads, hidden // heads))
        nn.init.xavier_uniform_(self.relation_keys)
        self.node_ffn = nn.Sequential(nn.Linear(hidden, hidden * 2), nn.GELU(), nn.Linear(hidden * 2, hidden))
        self.edge_ffn = nn.ModuleList([nn.Sequential(nn.Linear(hidden, hidden * 2), nn.GELU(), nn.Linear(hidden * 2, hidden)) for _ in range(relations)])
        self.attention_dropout = nn.Dropout(attention_dropout)

    def forward(self, nodes: torch.Tensor, indices: list, edges: list):
        normalized = self.node_norm(nodes)
        shape = (-1, self.heads, self.hidden // self.heads)
        query = self.query(normalized).view(shape)
        key = self.key(normalized).view(shape)
        value = self.value(normalized).view(shape)
        destinations, scores, messages, next_edges = [], [], [], []
        for relation, (index, attributes) in enumerate(zip(indices, edges)):
            source, destination = index
            edge_normalized = self.edge_norm[relation](attributes)
            # Transform each node once per relation, instead of allocating an E×H×D×D tensor.
            transformed_key = torch.einsum("hij,nhj->nhi", self.relation_keys[relation], key)
            vector_score = query[destination] * transformed_key[source] + self.edge_bias[relation](edge_normalized).view(shape)
            scalar_score = (vector_score.sum(-1) / math.sqrt(self.hidden // self.heads)).clamp(-5, 5)
            message = value[source] * self.edge_gate[relation](edge_normalized).view(shape).sigmoid()
            updated = attributes + self.edge_output[relation](vector_score.reshape(-1, self.hidden))
            updated = updated + self.edge_ffn[relation](updated)
            destinations.append(destination)
            scores.append(scalar_score)
            messages.append(message)
            next_edges.append(updated)
        destination = torch.cat(destinations)
        attention = segment_softmax(torch.cat(scores), destination, num_nodes=len(nodes))
        message = self.attention_dropout(attention).unsqueeze(-1) * torch.cat(messages)
        aggregate = nodes.new_zeros((len(nodes), self.heads, self.hidden // self.heads))
        aggregate.index_add_(0, destination, message)
        updated_nodes = nodes + self.node_output(aggregate.flatten(1))
        # Preserve the published code's normalization/FFN ordering exactly.
        normalized_nodes = self.node_ffn_norm(updated_nodes)
        updated_nodes = normalized_nodes + self.node_ffn(normalized_nodes)
        return updated_nodes, next_edges

    def forward_queries(self, nodes, indices, edges, target_index, target_edges):
        """Read every seed without adding unsampled edges to message passing.

        Use the same relation-0 edge update as the published block. This repairs
        the upstream readout's omission of seeds absent from sampled e_id.
        No new parameters, neighbors, attention edges or labels are introduced.
        """
        updated_nodes, next_edges = self.forward(nodes, indices, edges)
        normalized = self.node_norm(nodes)
        shape = (-1, self.heads, self.hidden // self.heads)
        query = self.query(normalized).view(shape)
        key = self.key(normalized).view(shape)
        transformed = torch.einsum('hij,nhj->nhi', self.relation_keys[0], key)
        source, destination = target_index
        edge_normalized = self.edge_norm[0](target_edges)
        vector = query[destination] * transformed[source] + self.edge_bias[0](edge_normalized).view(shape)
        target_edges = target_edges + self.edge_output[0](vector.reshape(-1, self.hidden))
        target_edges = target_edges + self.edge_ffn[0](target_edges)
        return updated_nodes, next_edges, target_edges


class FraudGT(nn.Module):
    """Basic, PE and Multi variants; 34 business features in every variant."""

    def __init__(self, variant: str, readout="official"):
        super().__init__()
        self.variant = variant
        self.readout = readout
        self.use_ports = variant in ("pe_fraudgt_format", "multi_fraudgt_format")
        self.reverse = variant == "multi_fraudgt_format"
        # Official defaults set add_ego_id=False; only the Multi YAML enables it.
        self.use_ego = self.reverse
        relations = 2 if self.reverse else 1
        port_columns = 1 if self.reverse else (2 if self.use_ports else 0)
        self.node_encoder = nn.Linear(20 if self.use_ego else 19, 64)
        self.edge_encoder = nn.ModuleList([nn.Linear(EDGE_DIM + port_columns, 64) for _ in range(relations)])
        self.layers = nn.ModuleList([FraudGTBlock(relations) for _ in range(2)])
        self.head = nn.Sequential(nn.Linear(192, 192), nn.ReLU(), nn.Linear(192, 1))
        self.checkpoint_layers = True

    def forward(self, batch: GraphBatch):
        masks = [batch.incoming] + ([batch.outgoing] if self.reverse else [])
        indices, edges = [], []
        for relation, mask in enumerate(masks):
            index = batch.edge_index[:, mask]
            if relation == 1:
                index = index.flip(0)
            attributes = batch.edge_features[mask]
            if self.use_ports:
                ports = batch.ports[mask, relation:relation + 1] if self.reverse else batch.ports[mask]
                attributes = torch.cat([attributes, ports], dim=1)
            indices.append(index)
            edges.append(self.edge_encoder[relation](attributes))
        nodes = self.node_encoder(batch.node_features if self.use_ego else batch.node_features[:, :19])
        if self.readout == 'official':
            # Same sampled-edge mask/order as upstream hetero_edge._apply_index.
            present = torch.nonzero(batch.target_edge_positions >= 0).flatten()
            selection = present[torch.argsort(batch.target_edge_positions[present])]
            for layer in self.layers:
                if self.training and self.checkpoint_layers:
                    from torch.utils.checkpoint import checkpoint
                    nodes, edges = checkpoint(layer, nodes, indices, edges, use_reentrant=False, preserve_rng_state=True)
                else:
                    nodes, edges = layer(nodes, indices, edges)
            positions = batch.target_edge_positions[selection]
            source, destination = batch.target_index[:, selection]
            representation = torch.cat([nodes[source], nodes[destination], edges[0][positions]], dim=1)
        elif self.readout == 'all_targets':
            # Optional deployment/diagnostic extension, disabled for the official comparison.
            attributes = batch.target_features
            if self.use_ports:
                ports = batch.target_ports[:, :1] if self.reverse else batch.target_ports
                attributes = torch.cat([attributes, ports], dim=1)
            queries = self.edge_encoder[0](attributes)
            for layer in self.layers:
                if self.training and self.checkpoint_layers:
                    from torch.utils.checkpoint import checkpoint
                    nodes, edges, queries = checkpoint(layer.forward_queries, nodes, indices, edges,
                        batch.target_index, queries, use_reentrant=False, preserve_rng_state=True)
                else:
                    nodes, edges, queries = layer.forward_queries(nodes, indices, edges, batch.target_index, queries)
            source, destination = batch.target_index
            representation = torch.cat([nodes[source], nodes[destination], queries], dim=1)
            selection = torch.arange(len(source), device=nodes.device)
        else:
            raise ValueError(self.readout)
        return self.head(representation).squeeze(-1), selection


def fgt_batch(p, sampled, order, node_mask):
    """PyG 가 뽑은 부분 그래프 → 모델 입력(학습 코드 fgt_paper/fraudgt_lab/data.py 의 materialize 와 같은 조립)."""
    rows = sampled[FORWARD].input_id.numpy()
    forward = order[FORWARD][sampled[FORWARD].e_id.numpy()]
    reverse = order[REVERSE][sampled[REVERSE].e_id.numpy()]
    context = np.r_[forward, reverse]
    index = np.concatenate([sampled[FORWARD].edge_index.numpy(), sampled[REVERSE].edge_index.numpy()[::-1]], axis=1)
    target_index = sampled[FORWARD].edge_label_index.numpy()
    ego = np.zeros(sampled['node'].num_nodes, np.float32); ego[np.unique(target_index)] = 1
    node_features = np.column_stack([sampled['node'].x.numpy() * node_mask, ego]).astype(np.float32)
    return rows, forward, reverse, node_features, index, context, target_index


class FgtPredictor:
    """가중치를 한 번 읽어 두고 여러 번 채점한다."""

    def __init__(self, model_dir, device='cpu', threads=2):
        model_dir = Path(model_dir)
        self.config = json.loads((model_dir / 'model_config.json').read_text())
        path = model_dir / self.config['checkpoint']
        if sha256(path) != self.config['checkpoint_sha256']:
            raise ValueError(f'가중치 파일의 sha256 이 model_config.json 과 다르다: {path}')
        torch.set_num_threads(threads)
        self.device = torch.device(device)
        if self.device.type == 'cuda' and not torch.cuda.is_available():
            raise RuntimeError('CUDA 를 지정했지만 쓸 수 없다')
        assert self.config['edge_columns'] == FGT_EDGE_COLUMNS and self.config['node_columns'] == NODE_NAMES + ['ego']
        self.model = FraudGT('multi_fraudgt_format', readout='all_targets')
        saved = torch.load(path, map_location='cpu', weights_only=True)
        self.model.load_state_dict(saved['state_dict'], strict=True)
        self.model.to(self.device).eval()
        self.edge_mask = np.r_[NUMERIC_MASK, np.zeros(len(FORMAT_NAMES)), np.ones(len(X7_FLOAT) + len(X7_BITS))].astype(np.float32)

    def edge_input(self, p, rows):
        return fgt_edge_input(p, rows) * self.edge_mask

    @torch.inference_mode()
    def predict(self, p, rows, context_end, threshold=0.5, batch_size=2048, seed=42, log=print):
        """rows 의 거래를 context_end 마감까지의 누적 그래프로 채점한다(계좌 피처도 context_end 마감 기준).
        이웃은 PyG LinkNeighborLoader 로 2홉 각 50개를 무작위로 뽑는다(복원 없이). seed 가 같으면 같은 결과다.
        반환: edge_id, day, logit, risk_score(확률), alert(risk_score ≥ threshold)"""
        rows = np.asarray(rows, np.int64); t0 = time.time()
        if p.day[rows].max() > np.datetime64(context_end, 'D'):
            raise ValueError('context_end 뒤의 거래는 채점할 수 없다(그래프에 없다)')
        keep = np.flatnonzero(p.day <= np.datetime64(context_end, 'D'))
        if len(keep) != len(p.day):
            raise ValueError('prepare(end_date=context_end) 로 전처리한 자료를 넣는다')
        node_x = node_features_at(p.con, context_end)
        graph, order = build_fgt_graph(p, node_x)
        log(f'누적 그래프({context_end} 마감) — {time.time() - t0:.1f}초')
        logit = np.full(len(rows), np.nan, np.float32)
        with torch.random.fork_rng(devices=[]):
            torch.manual_seed(seed)
            loader = LinkNeighborLoader(graph, num_neighbors=[50, 50], edge_label_index=(FORWARD, torch.from_numpy(np.stack([p.src[rows], p.dst[rows]]))),
                                        batch_size=batch_size, shuffle=False, replace=False, subgraph_type='directional', num_workers=0,
                                        is_sorted=True, generator=torch.Generator().manual_seed(seed))
            for sampled in loader:
                local, forward, reverse, x, index, context, target_index = fgt_batch(p, sampled, order, NODE_MASK)
                targets = rows[local]
                batch = GraphBatch(*[torch.from_numpy(np.ascontiguousarray(v)) for v in (
                    x, index, self.edge_input(p, context), target_index, self.edge_input(p, targets),
                    np.arange(len(context)) < len(forward), np.arange(len(context)) >= len(forward), np.full(len(local), -1, np.int64),
                    p.ports[context], p.ports[targets])]).to(self.device)
                result, selected = self.model(batch)
                assert np.array_equal(selected.cpu().numpy(), np.arange(len(local)))
                logit[local] = result.float().cpu().numpy()
        log(f'{len(rows):,}건 채점 — {time.time() - t0:.1f}초')
        if not np.isfinite(logit).all():
            raise ValueError('점수가 비었다')
        prob = sigmoid(logit)
        return pd.DataFrame(dict(edge_id=p.edge_id[rows], day=p.day[rows], logit=logit, risk_score=prob, alert=prob >= threshold,
                                 threshold=threshold, model_version=self.config['model_version']))
