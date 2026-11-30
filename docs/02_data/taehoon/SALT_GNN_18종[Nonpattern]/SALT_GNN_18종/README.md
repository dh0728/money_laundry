# SALT-GNN 18종 백엔드 전달본

작성 2026-11-28 · 패턴 전용 피처 정리(18종) 실험의 SALT-GNN, 논문 방식 학습 6에폭 중 4에폭 가중치

거래 표와 KYC 표를 받아 18종 피처를 만들고, 일마감 그래프를 구성해 거래마다 자금세탁 위험 점수를 낸다. 노트북 한 개(`SALT_GNN_18종_전처리부터_추론.ipynb`)에 전처리부터 채점까지 모든 코드가 들어 있다. 별도 패키지는 없다.

## 1. 폴더 구성

| 경로 | 내용 |
| --- | --- |
| `SALT_GNN_18종_전처리부터_추론.ipynb` | 전체 코드. 위에서부터 실행하면 예제 자료로 채점까지 끝난다(CPU, 약 6초) |
| `models/salt_gnn18_epoch4.pt` | 가중치(`state_dict`, 학습되는 값 41,582개) |
| `models/model_config.json` | 모델 구조, 입력 열 순서, 그래프 규칙, 임계값, 학습 설정, Test 성능, 가중치 sha256 |
| `assets/currency_scale.parquet` | 통화별 금액 보정값(학습 때 고정한 값, 15개 통화) |
| `examples/transactions.parquet`, `examples/kyc.parquet` | 합성 예제(거래 6,770건, 계좌 203개, 2023-01-01~01-21) |
| `outputs/salt_gnn18_scores.csv` | 노트북을 예제로 실행한 결과 |
| `verification/*.json` | 검증 기록(5절) |
| `requirements.txt` | 검증한 패키지 버전 |

## 2. 실행

```bash
pip install -r requirements.txt          # torch 는 requirements.txt 의 안내대로 먼저 설치
jupyter lab SALT_GNN_18종_전처리부터_추론.ipynb   # 이 폴더를 작업 폴더로 열고 위에서부터 실행
```

실제 자료로 바꿀 때는 노트북 **0. 설정** 셀의 `transactions`, `kyc`, `target_start`, `target_end`만 바꾼다. 코드에서 쓸 때의 흐름은 다음과 같다.

```python
prepared = prepare(거래표, KYC표, 'assets/currency_scale.parquet', end_date=target_end)   # 18종(거래 쪽)·포트·그래프 배열
rows = prepared.targets(target_start, target_end)                                          # 채점할 거래(날짜, edge_id 순)
predictor = SaltPredictor('models', device='cpu')                                          # 프로세스 시작 때 한 번
scores = predictor.predict(prepared, rows, threshold=0.5)                                  # 날짜마다 그날 마감 기준 계좌 피처·그래프
result = prepared.expand_duplicates(scores)                                                # 중복으로 합쳐진 원래 거래에도 같은 점수
```

## 3. 입력 표 계약

| 표 | 열 | 형식과 규칙 |
| --- | --- | --- |
| 거래 | `edge_id` | 정수, 겹치지 않음, 0 이상 2^31 미만 |
| | `ts` | 시간대 없는 TIMESTAMP, **분 단위**(초가 있으면 거부). 원천 달력 기준 |
| | `src`, `dst` | 보낸·받은 계좌 ID(정수, 0 이상 2^31 미만). KYC 의 `node_id` 와 같은 번호 체계 |
| | `paid`, `received` | 보낸·받은 금액(0 이상, 유한) |
| | `payment_currency`, `receiving_currency` | 통화 이름. `assets/currency_scale.parquet` 의 이름과 같아야 한다(IBM AML 표기: `US Dollar`, `Euro`, `Yen` 등). 없는 통화는 금액 보정 피처가 0 |
| | `payment_format` | 결제방식. **모델 입력이 아니다.** 중복 판정에만 쓴다 |
| KYC | `node_id` | 거래에 나오는 모든 계좌가 있어야 한다 |
| | `entity_id` | 소유주 ID(문자열·정수 모두 가능). 없으면 null. 소유주 피처 2종에 쓴다 |

- **이력:** 채점 날짜까지의 거래 이력을 계좌 단위로 빠짐없이 넣는다. 정상 거래도 넣어야 한다. 누적 피처(상대 계좌 수, 쌍 이력 등)가 이력 길이에 따라 달라진다. 학습·Test 때는 2022-08-01부터의 이력을 썼다(Test 시점에서 약 2.5개월).
- **중복:** `ts, src, dst, paid, received, 두 통화, payment_format`이 모두 같은 거래는 `edge_id`가 가장 작은 것만 남긴다(학습 때와 같다). 출력에서는 합쳐진 거래에도 같은 점수가 붙는다(`merged_duplicate = True`).
- **라벨은 쓰지 않는다.** 정답이나 패턴 정보는 입력에 넣지 않는다.

## 4. 18종 피처와 모델 입력

| 묶음 | 피처 | 시간 기준 |
| --- | --- | --- |
| 계좌 5종 | `log_out_neighbors`, `log_in_neighbors`, `log_reciprocal_neighbors`, `log_entity_observed_accounts`, `log_entity_out_diversity` | 채점 날짜 **마감**까지 |
| 거래 6종 | `pair_prior_count`, `pair_gap_minutes`, `receiver_gap_minutes` | 그 거래 시각 1분 전까지 |
| | `reverse_history_count`, `pair_age_at_day_start` | 그 거래 날짜 시작 전까지 |
| | `paid_currency_z` | 고정 보정값(`assets/currency_scale.parquet`) |
| HGB 에서 쓰던 7종(11열) | `minute_receiver_vs_prior_hour`, `src/dst_day_ccy_flow_balance`, `src/dst_day_ccy_rate_vs_prior`, `src/dst_prior_ccy_amount_vs_mean`, `src_day_ccy_log_matching_in_amount`, `src/dst_prior_ccy_amount_seen`, `pair_amount_seen_before_day` | 그날 값은 그 거래 날짜 **마감**까지, 과거 값은 그 날짜 시작 전까지 |
| 구조 정보(피처 수에 안 셈) | 수신·송신 포트 번호, 대상 계좌 표시(ego), 계좌 degree | 포트는 상대 계좌를 처음 거래한 순서, degree 는 채점 날짜 마감까지 |

- **모델 입력 열:** 계좌 입력은 20열(V10 계좌 19열 + ego), 거래 입력은 35열(V10 거래 숫자 14열 + 결제방식 8열 + 포트 2열 + 7종 11열)이다. 18종에 없는 열(계좌 14열, 거래 숫자 8열, 결제방식 8열)은 0이다. 학습 때도 0으로 가렸다.
- **열 순서:** `models/model_config.json`의 `node_columns`, `edge_columns`에 있다.
- **각 피처의 정확한 식:** 노트북 3~5절 함수의 설명에 있다.

## 5. 그래프와 채점 방식

- **그래프 범위:** 채점 날짜 D의 거래는 D 마감(D 24시 전)까지의 거래로 만든 그래프에서 채점한다.
- **이웃 고르기:** 대상 거래의 송·수신 계좌에서 시작해 2홉까지 넓힌다. 계좌마다, 방향마다 다음을 가져온다.
  - 대상과 같은 분의 거래는 전부 가져온다.
  - 나머지는 우선순위 순으로 최대 100건을 가져온다.
  - 우선순위는 DuckDB `hash(edge_id, 계좌 node_id, 42)`로 정한다. 의사난수 순서지만 고정돼 있어 매번 같은 결과가 나온다.
- **묶음:** 같은 날짜의 대상 1,024건을 한 그래프로 묶는다. 간선이 100만 개를 넘으면 반으로 나눈다. 학습 때 Test 채점과 같은 방식이다.
  - 묶음 안 다른 대상의 이웃도 같은 그래프에 들어간다. 그래서 묶음 구성이 바뀌면 점수가 조금 달라진다. Test 채점 때와 같은 묶음으로 넣으면 저장된 Test 점수가 그대로 나온다(7절).
- **점수:** 출력은 `logit`(logit1 − logit0)이고, `risk_score = sigmoid(logit)`이다.

## 6. 임계값과 Test 성능

Test 기간은 2022-10-14~10-31이다. 패턴 양성 25,896건 전부와 정상 거래 6% 표본을 썼고, 정상 표본은 가중치로 33,371,533건으로 복원했다. 무패턴 양성은 뺐다.

| 기준 | 확률 임계값 | 정밀도 | 재현율 | F1 | 놓친 패턴 | 오탐 |
| --- | --- | --- | --- | --- | --- | --- |
| 확률 0.5 (노트북 기본값) | 0.5 | 83.7% | 98.8% | 0.906 | 310 | 5,000 |
| 검증에서 정밀도 90%로 맞춘 값 | 0.5433 (logit 0.1735) | 84.4% | 98.6% | — | — | 4,733 |

- **ROC-AUC:** 0.999979
- **PR-AUC:** 0.975
- **두 임계값 모두 `models/model_config.json`의 `thresholds`에 있다.**
- **비교:** 같은 Test 기준으로 Multi-FraudGT 18종이 더 높다(PR-AUC 0.990, F1 0.949). 자세한 값은 `패턴전용_피처정리_20261119/결과/07_SALT_FGT_18종_Test비교.md`에 있다.

## 7. 검증

| 파일 | 확인한 것 | 결과 |
| --- | --- | --- |
| `verification/feature_parity.json` | 노트북 전처리 값과 학습 캐시 값 비교. HI-Large에서 계좌 3,031개의 전체 이력(거래 41만 건)을 떼어 계산했다. 대상: 18종 전부, 포트, 계좌 degree, 계좌별 이웃 순서(우선순위·시간) | 41개 묶음 모두 **차이 0** |
| `verification/model_parity.json` | 같은 Test 묶음에서 노트북 코드와 학습 코드(C 샘플러 + DailyData + DailySALT)의 그래프와 점수 비교 | Test 4개 묶음(2,048건)에서 그래프 완전히 같음, 로짓 차이 **0**. 저장된 Test 점수(GPU)와 차이 최대 0.0000076 |
| `verification/notebook_run.json` | 합성 예제로 노트북 전체 실행 | 실행 성공 |

- **확인 방식:** 검증 스크립트는 노트북에서 코드 셀을 그대로 꺼내 실행했다. 노트북에 든 코드와 검증한 코드가 같다.
- **확인하지 못한 것:** 실제 서버 자료 형식과 운영 규모(전체 1.7억 건) 처리 시간은 확인하지 않았다.

## 8. 주의할 점

- **일마감 방식이다.** 그날 피처와 그래프에는 그 거래보다 늦게 일어난 같은 날 거래도 들어간다(학습·Test 때와 같다). 거래 직전에 실시간으로 점수를 내는 용도로 쓰려면, 미래 거래를 막은 조건으로 다시 학습하고 검증해야 한다.
- **합성 예제의 점수에는 의미가 없다.** 예제는 실행 경로를 확인하려고 만든 작은 자료라 학습 자료와 분포가 다르다. 경보 비율이 높게 나오는 것은 이 때문이다.
- **운영 규모:** 노트북은 거래 배열과 그래프 색인을 메모리에 올린다. HI-Large 전체(1.7억 건)를 처리하려면 DuckDB 메모리 한도와 임시 폴더를 크게 잡아야 한다.
  - 계좌 피처는 날짜마다 전체 이력을 다시 집계한다. 매일 돌리는 배치라면 전날 결과에 그날 거래만 더하는 방식이 낫다. 식은 노트북 5절과 같다.
- **ID 범위:** 거래·계좌 ID는 2^31 미만이어야 한다. 이웃 우선순위 hash 를 학습 때와 같은 INTEGER 형으로 계산하기 때문이다. 큰 ID 는 다시 번호를 매겨 넣는다.
- **DuckDB 버전:** 버전이 바뀌면 hash 값이 달라져, 이웃이 100건을 넘는 계좌에서 고르는 이웃이 바뀔 수 있다. `duckdb==2.0.0`으로 고정한다.
- **보정값을 다시 맞추지 않는다.** 금액 보정값(`currency_scale.parquet`)과 degree 정규화 상수(`delta`, 가중치 안에 있음)는 학습 때 고정한 값이다.

## 9. 학습 정보(참고)

- **학습 구간:** 2022-08-08~09-25. 정상 거래 전부와 패턴 양성을 썼고, 무패턴 양성은 학습·평가 대상에서 뺐다(그래프에는 거래로 남겼다).
- **학습 설정:** Adam, 학습률 0.0012 고정, 양성 가중 7, 기울기 자르기 5, 논리 배치 8,192, 시드 42.
- **가중치 선택:** 6에폭을 돌렸고, 점검 구간(2022-09-26~10-08)의 확률 0.5 기준 F1이 가장 높은 4에폭을 골랐다.
- **학습 코드:** `패턴전용_피처정리_20261119/code/16_gnn_for_fusion.py`, `code/49_chain_paper_salt.sh`, 팀 SALT-GNN 노트북의 `salt_daily` 패키지. 채점에는 필요 없어 전달하지 않는다.
