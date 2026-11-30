# Multi-FraudGT 18종 백엔드 전달본

작성 2026-11-28 · 패턴 전용 피처 정리(18종) 실험의 Multi-FraudGT, 논문 실험 방식 학습 284에폭 중 276에폭 가중치

거래 표와 KYC 표를 받아 18종 피처를 만들고, 누적 그래프에서 이웃을 뽑아 거래마다 자금세탁 위험 점수를 낸다. 노트북 한 개(`Multi_FraudGT_18종_전처리부터_추론.ipynb`)에 전처리부터 채점까지 모든 코드가 들어 있다. 별도 패키지는 없다.

팀이 11-11에 전달한 `Multi_FraudGT_HGB_백엔드전처리_20261111`(34종 GNN + HGB + 결합 회귀)과는 다른 모델이다.

| 항목 | 11-11 전달본 | 이번 전달본 |
| --- | --- | --- |
| 모델 구성 | GNN + HGB + 결합 회귀 | GNN 하나 |
| 피처 | GNN 34종 | 18종 |
| 결제방식 | 입력 | 입력에서 뺌 |
| 학습 방식 | 팀 방식 | 논문 실험 방식(500에폭 일정 중 284에폭) |

## 1. 폴더 구성

| 경로 | 내용 |
| --- | --- |
| `Multi_FraudGT_18종_전처리부터_추론.ipynb` | 전체 코드. 위에서부터 실행하면 예제 자료로 채점까지 끝난다(CPU, 약 5초) |
| `models/multi_fraudgt18_epoch276.pt` | 가중치(`state_dict`) |
| `models/model_config.json` | 모델 구조, 입력 열 순서, 그래프 규칙, 임계값, 학습 설정, Test 성능, 가중치 sha256 |
| `assets/currency_scale.parquet` | 통화별 금액 보정값(학습 때 고정한 값, 15개 통화) |
| `examples/transactions.parquet`, `examples/kyc.parquet` | 합성 예제(거래 6,770건, 계좌 203개, 2023-01-01~01-21) |
| `outputs/multi_fraudgt18_scores.csv` | 노트북을 예제로 실행한 결과 |
| `verification/*.json` | 검증 기록(7절) |
| `requirements.txt` | 검증한 패키지 버전 |

## 2. 실행

```bash
pip install -r requirements.txt          # torch·pyg_lib 는 requirements.txt 의 안내대로 먼저 설치
jupyter lab Multi_FraudGT_18종_전처리부터_추론.ipynb   # 이 폴더를 작업 폴더로 열고 위에서부터 실행
```

실제 자료로 바꿀 때는 노트북 **0. 설정** 셀의 `transactions`, `kyc`, `target_start`, `target_end`, `context_end`만 바꾼다. 코드에서 쓸 때의 흐름은 다음과 같다.

```python
prepared = prepare(거래표, KYC표, 'assets/currency_scale.parquet', end_date=context_end)   # context_end 까지의 거래만 쓴다
rows = prepared.targets(target_start, target_end)
predictor = FgtPredictor('models', device='cpu')                                            # 프로세스 시작 때 한 번
scores = predictor.predict(prepared, rows, context_end, threshold=0.5, seed=42)
result = prepared.expand_duplicates(scores)                                                 # 중복으로 합쳐진 원래 거래에도 같은 점수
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

- **이력:** `context_end`까지의 거래 이력을 계좌 단위로 빠짐없이 넣는다. 정상 거래도 넣어야 한다. 누적 피처가 이력 길이에 따라 달라진다. 학습·Test 때는 2022-08-01부터의 이력을 썼다.
- **중복:** 모든 값이 같은 거래는 `edge_id`가 가장 작은 것만 남긴다(학습 때와 같다). 출력에서는 합쳐진 거래에도 같은 점수가 붙는다(`merged_duplicate = True`).
- **라벨은 쓰지 않는다.**

## 4. 18종 피처와 모델 입력

| 묶음 | 피처 | 시간 기준 |
| --- | --- | --- |
| 계좌 5종 | `log_out_neighbors`, `log_in_neighbors`, `log_reciprocal_neighbors`, `log_entity_observed_accounts`, `log_entity_out_diversity` | `context_end` **마감**까지 |
| 거래 6종 | `pair_prior_count`, `pair_gap_minutes`, `receiver_gap_minutes` | 그 거래 시각 1분 전까지 |
| | `reverse_history_count`, `pair_age_at_day_start` | 그 거래 날짜 시작 전까지 |
| | `paid_currency_z` | 고정 보정값(`assets/currency_scale.parquet`) |
| HGB 에서 쓰던 7종(11열) | `minute_receiver_vs_prior_hour`, `src/dst_day_ccy_flow_balance`, `src/dst_day_ccy_rate_vs_prior`, `src/dst_prior_ccy_amount_vs_mean`, `src_day_ccy_log_matching_in_amount`, `src/dst_prior_ccy_amount_seen`, `pair_amount_seen_before_day` | 그날 값은 그 거래 날짜 **마감**까지, 과거 값은 그 날짜 시작 전까지 |
| 구조 정보(피처 수에 안 셈) | 수신·송신 포트 번호, 대상 계좌 표시(ego), 역방향 관계 | 포트는 상대 계좌를 처음 거래한 순서 |

- **모델 입력 열:**
  - 계좌 입력은 20열(V10 계좌 19열 + ego)이다.
  - 거래 입력은 33열(V10 거래 숫자 14열 + 결제방식 8열 + 7종 11열)이고, 관계마다 포트 1열이 붙는다(정방향은 수신 포트, 역방향은 송신 포트).
  - 18종에 없는 열은 0이다. 학습 때도 0으로 가렸다.
- **열 순서:** `models/model_config.json`의 `node_columns`, `edge_columns`에 있다.
- **각 피처의 정확한 식:** 노트북 3~5절 함수의 설명에 있다.

## 5. 그래프와 채점 방식

- **그래프 범위:** `context_end` 마감까지의 모든 거래로 누적 그래프를 만든다. 관계는 두 개다.
  - 정방향: 보낸 계좌 → 받은 계좌
  - 역방향: 받은 계좌 → 보낸 계좌
- **이웃 고르기:** PyG `LinkNeighborLoader`로 2홉 이웃을 50개씩 무작위로 뽑는다(복원 없이, directional). 계좌별 거래는 (분, edge_id) 순으로 정렬해 두며, 학습 때와 같다.
- **묶음:** 2,048건씩 한 그래프로 묶는다. 묶음 안 다른 대상의 이웃도 같은 그래프에 들어간다.
- **무작위성:** 이웃이 50개를 넘는 계좌에서는 고르는 이웃이 무작위다. `seed`가 같으면 같은 결과가 나오지만, seed나 묶음 구성이 바뀌면 점수가 조금 달라진다.
- **점수:** 출력은 `logit` 하나이고, `risk_score = sigmoid(logit)`이다. 대상 거래는 이웃 추출에 뽑혔는지와 관계없이 모두 채점한다(`all_targets` 방식).

## 6. 임계값과 Test 성능

Test 기간은 2022-10-14~10-31이다. 패턴 양성 25,896건 전부와 정상 거래 6% 표본을 썼고, 정상 표본은 가중치로 33,371,533건으로 복원했다. 무패턴 양성은 뺐다. 그래프와 계좌 피처는 10-31 마감 기준이다.

| 기준 | 확률 임계값 | 정밀도 | 재현율 | F1 | 놓친 패턴 | 오탐 |
| --- | --- | --- | --- | --- | --- | --- |
| 확률 0.5 (노트북 기본값) | 0.5 | 92.1% | 97.9% | 0.949 | 531 | 2,183 |
| 검증에서 정밀도 90%로 맞춘 값 | 0.2651 (logit −1.0198) | 89.6% | 98.9% | — | — | 2,967 |

- **ROC-AUC:** 0.999992
- **PR-AUC:** 0.990
- **두 임계값 모두 `models/model_config.json`의 `thresholds`에 있다.**
- **비교:** 같은 Test 기준으로 SALT-GNN 18종보다 높다(SALT-GNN은 PR-AUC 0.975, F1 0.906).

## 7. 검증

| 파일 | 확인한 것 | 결과 |
| --- | --- | --- |
| `verification/feature_parity.json` | 노트북 전처리 값과 학습 캐시 값 비교. HI-Large에서 계좌 3,031개의 전체 이력(거래 41만 건)을 떼어 계산했다. 대상: 18종 전부, 포트, 계좌별 거래 순서 | 41개 묶음 모두 **차이 0** |
| `verification/model_parity.json` | 학습 코드의 Test 그래프에서 뽑은 같은 부분 그래프로 노트북 코드와 학습 코드(FeatureAdapter + FraudGT)의 입력 텐서와 점수 비교 | 2개 묶음(1,024건)에서 입력 텐서 9개 모두 같음, 로짓 차이 **0**. 저장된 Test 점수와는 묶음 크기·무작위 이웃이 달라 로짓이 평균 1.4~1.5 다르지만 확률 0.5 기준 경보 판정은 100% 같음 |
| `verification/notebook_run.json` | 합성 예제로 노트북 전체 실행 | 실행 성공 |

- **확인 방식:** 검증 스크립트는 노트북에서 코드 셀을 그대로 꺼내 실행했다.
- **확인하지 못한 것:** 실제 서버 자료 형식과 운영 규모 처리 시간은 확인하지 않았다.

## 8. 주의할 점

- **Test 성능은 기간 끝(10-31) 마감 그래프로 잰 값이다.** 10-14 거래도 10-31까지의 거래가 들어간 그래프와 계좌 피처로 채점했다.
  - 운영에서 `context_end`를 채점 날짜로 두면, 그래프와 계좌 피처에 미래 거래가 덜 들어간다.
  - 그 조건의 성능은 측정하지 않았다.
  - 거래 직전 실시간 채점에 쓰려면, 미래 거래를 막은 조건으로 다시 검증해야 한다.
- **합성 예제의 점수에는 의미가 없다.** 실행 경로를 확인하려고 만든 작은 자료라 학습 자료와 분포가 다르다.
- **운영 규모:** 노트북은 거래 배열과 그래프를 메모리에 올린다. HI-Large 전체(1.7억 건)를 처리하려면 DuckDB 메모리 한도와 임시 폴더를 크게 잡아야 한다. 그래프는 학습 때처럼 디스크 매핑(CSC) 저장소로 바꾸는 것이 좋다.
- **보정값을 다시 맞추지 않는다.** 금액 보정값(`currency_scale.parquet`)은 학습 때 고정한 값이다.

## 9. 학습 정보(참고)

- **학습 구간:** 2022-08-08~09-25. 무패턴 양성은 학습·평가 대상에서 뺐다(그래프에는 거래로 남겼다).
- **학습 설정:**
  - AdamW, 학습률 0.001, 5에폭 동안 올린 뒤 cosine으로 줄임(500에폭 일정)
  - 양성 가중 6, 묶음 2,048 × 누적 8, 에폭당 256번 갱신, 시드 42
- **가중치 선택:** 284에폭까지 돌렸고, 4에폭마다 검증 표본의 확률 0.5 기준 F1을 쟀다. 가장 높은 276에폭을 골랐다(검증 F1 0.962, AP 0.995).
- **학습 코드:** `패턴전용_피처정리_20261119/fgt_paper`(팀 FraudGT 코드 사본에 18종 입력을 넣은 것). 채점에는 필요 없어 전달하지 않는다.
