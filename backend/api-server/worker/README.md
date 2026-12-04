# 백엔드 워커 배포

백엔드 워커는 API 컨테이너에서 Spring이 실행한다. 모델은 추론 서버(`backend/inference-server`, [README](../../inference-server/README.md))에서만 돌고, 백엔드는 입력을 보내고 결과를 받아온다.

### 폴더 구조와 파이프라인 순서

폴더는 Spring 분석 단계(`AnalysisStage`, `analysis_entry.py --stage`) 순서를 따른다. 진입점 파일은 배포 설정이 경로를 가리키므로 worker 루트에 둔다.

| 순서 | 단계 | 폴더 | 진입점 |
|---|---|---|---|
| ① | 원장 파일 수집·적재 | `ingest/` (`ledger_csv.py` 검사, `ledger_ingest.py` 적재) | `ingest_entry.py` |
| ⑤ | 모델 입력 준비 | `features/` | `analysis_entry.py --stage FEATURES` |
| ⑥ | 모델 추론 | `inference/` (상대편은 `backend/inference-server`) | `analysis_entry.py --stage INFERENCE` |
| ⑦ | 점수 저장 | `scores/` | `analysis_entry.py --stage SCORES` |
| ⑧ | Alert 구성 | `alerts/` | `analysis_entry.py --stage ALERTS` |
| ⑨ | Alert 유형 판정 | `alert_types/` | `analysis_entry.py --stage ALERT_TYPES` |

`models/<모델이름>/`에는 버전(`spec.py`)과 입력 만들기(`build_input.py`)만 있고, `models/registry.py`가 모델 종류(이진 `BINARY`·Alert 유형 `ALERT_TYPE`)별로 어느 버전을 쓸지 정한다. ⑤가 `build_input`을 부른다. 같은 버전의 모델 실행(`model.py`)은 추론 서버의 `models/`에 있다. 분석 단계는 `analysis_entry.py`의 `STAGES` 표가 각 폴더의 `run(connection, execution, context)`로 연결한다.

②적재 완료 대기(WAIT_INGEST)·④분석 입력 고정(FREEZE_INPUT)·⑩Alert 공개(COMPLETE)는 Spring(`analysis`, `analysis.freeze`, `analysis.publish`)이 맡는다. 여러 단계가 함께 쓰는 실행 식별·전송 형식·원문 보호·점수 공통 검사·모델 오류 계약·실행 잠금은 `common/`, DB 관리 도구(`configure_analysis_db.py`, `*.sql`)는 루트, 오프라인 평가는 `tools/`, 테스트는 `tests/`다. import는 worker 루트 기준 패키지 경로(`from alerts.flow_graph import FlowIndex`)를 쓴다. 테스트는 api-server 폴더에서 `python -B -m unittest discover -s worker -p "test_*.py"`로 실행한다.

### 모델과 임시 추론

새 분석의 이진 모델은 `fraudgt18_e276_v1/materials-v1`(팀원 Multi-FraudGT 18종)이다. 백엔드는 대상 `tx_id`와 재료(`features/materials.py`)만 보내고, 피처·그래프·점수는 추론 서버 `models/multi_fraudgt18`이 만든다. 새 실행의 첫 바인딩 때 `analysis.jobs.threshold_value`를 권장값 0.26505756880786063(검증 정밀도 90% 기준, `models/multi_fraudgt18/spec.py`의 `RECOMMENDED_THRESHOLD`, 임계값을 바꾸는 유일한 곳)로 기록한다. Alert 유형 모델은 `s14-alert-type-v1`(팀원 ExtraTrees S14-train, 추론 서버 `models/s14_alert_type`)이다. 거래가 아니라 Alert 하나의 핵심 거래(SEED·CONNECTION) 묶음을 판정해 6유형(FAN_OUT·FAN_IN·CYCLE·SCATTER_GATHER·GATHER_SCATTER·RANDOM) 확률을 준다. 테스트용 `demo-random-v1`은 이진 값을 [0,1) 균등 난수로, Alert 유형 값을 6개 균등 난수를 합계 1로 정규화해 만든다. 탐지 성능을 의미하지 않는다.

- API와 추론 서버를 함께 배포한다. CSV를 다시 만들 필요는 없다.
- 기존 일반 더미 바인딩은 유지한다. 삭제된 demo-labels 버전의 미완료 실행은 새 실행이 필요하며 완료 이력은 그대로 둔다.
- 모델을 바꿀 때는 등록표와 추론 서버 모델 폴더만 바꾼다. 요청·재료·결과 전달과 검증 구조는 유지한다.

연결 범위는 입력 준비 → S3 게시 → 추론 API → 결과 수집/검증 → 점수 DB 저장이다.
`analysis.scores`에는 이진 결과만 있다. ALERTS가 Alert 구성을 준비하면 ALERT_TYPES(`alert_types/alert_type_inference.py`)가 핵심 거래가 있는 계획마다 `alert_key`(plan_key+1)와 핵심 거래 `tx_id`를 한 요청으로 보낸다. 원장 사본은 이진 요청이 옮긴 위치를 그대로 쓰고(`current`), 서버 사본이 다르면(REPLICA_MISMATCH) 전체 입력으로 다시 보낸다. 새 대상이 없어 이진 모델을 건너뛴 실행은 Alert 유형 요청이 사본을 옮긴다. 결과(가장 높은 유형·그 확률·6유형 확률·모델 버전)는 `analysis.alert_plans`에 붙고, Spring이 Alert 버전과 함께 공개한다. 판정할 Alert가 없으면 요청 없이 끝난다. 결과가 잘못되면 공개를 멈추고 같은 밤 안에 자동 재시도하며, 재시도가 다 실패하면 실패로 남아 재개 시 유형 판정부터 다시 한다.
Spring은 GET으로 상태를 확인한다. 콜백 환경변수는 비워 둔다. ALERT_TYPES가 끝나면 `COMPLETE / COMPLETED`로 종료한다.

직원이 거래를 빼거나 옮기면 Spring이 구성이 바뀐 Alert만 `alert_type_rejudge_entry.py --request FILE --result FILE`(`alert_types/alert_type_rejudge.py`)로 다시 판정한다. 요청 파일은 Alert마다 현재 핵심 `tx_id`와, Spring이 고른 주변 거래 `contextTxIds`(핵심 계좌 소유주들의 판정일 앞 거래)다. 원장 사본 대신 그 거래와 계좌를 재료(`transactions`·`accounts`)로 싣고 같은 S3 입력 묶음·PUT·GET 길로 보낸 뒤 결과를 기다려 결과 파일에 Alert별 6유형 확률을 쓴다. DB에는 쓰지 않는다. 종료 코드 0 성공, 65 잘못된 요청·서버 실패, 77 그 밖의 실패.

## DB 역할과 초기 구조

기본 Flyway는 `db/migration/V1__initial_schema.sql` 하나다. Alert 거래에 당시 SEED 위험도를 함께 저장하여 목록 정렬의 JSON 반복 전개를 제거한다. 기존 V1이 적용된 dev는 사용자 결정에 따라 설정 백업 후 재초기화한다. 구 누적 이력이 있는 DB에 이 파일을 덮어 적용하지 않는다. [현재 ERD](../ERD.md)의 역할별 테이블과 [dev 업무 DB 재생성 절차](../../../deploy/split/README.md#dev-업무-db-재생성-초기-스키마-v1이-바뀐-경우)를 따른다. 스키마를 바꿀 때는 V2를 덧붙이지 않고 V1을 고친 뒤 DB를 다시 만든다.

- 수신 `ingest_entry.py`는 날짜별 원장 파일을 검사하고 계좌·개체 원문을 암호화해 원장에 바로 넣으므로 API의 데이터 작업 계정을 사용한다. 계좌 ID는 `은행번호-은행 안 일련번호`로 붙인다. 한 행이라도 오류이면 파일 전체를 적재하지 않는다. `cryptography`는 이 단계의 AES-GCM 암호화/복호화와 Java 호환 검증에 필요하다. 조회 속도를 높이기 위한 라이브러리가 아니다.
- FEATURES/INFERENCE/SCORES/ALERTS는 `ANALYSIS_DB_USERNAME`·`ANALYSIS_DB_PASSWORD`의 별도 로그인으로 같은 DB에 접속한다. 누락 시 API 관리자 계정으로 대체하지 않는다. 자식 프로세스에서 원문 암호키와 API DB 환경변수를 제거한다.
- DB 관리자가 새 스키마 적용 후 `configure_analysis_db.py`를 명시 실행한다. 관리자 연결은 `PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD`, 생성할 계정은 위 두 분석 환경변수로만 전달한다. 로그인 이름은 환경별로 다르게 지정하고 비밀번호는 24자 이상으로 준비한다. 이 도구는 DB를 만들지 않으며 `analysis_permissions.sql`의 권한만 부여한다.
- 분석 역할은 보호·평가 스키마와 직원 비밀번호 해시를 읽지 못한다. 배정 후보는 `core.assignable_staff` 뷰로 읽고 배정 시각만 갱신한다. 분석 진입점도 보호 스키마 접근 권한이 있으면 실행을 거절한다.
- dev/prod 배포 설정은 `/aml/{환경}/analysis-db/username`, `/aml/{환경}/analysis-db/password`를 읽는다. 비밀번호는 SecureString으로 보관하고 같은 값을 DB 로그인에 설정한다. 스크립트 작성·테스트는 실제 서버 권한 설정이나 배포 완료를 의미하지 않는다.
## 1. 이미지 빌드

빌드 context는 `backend/api-server`다. 다음은 해당 폴더의 PowerShell 명령이다.

```powershell
docker build -f Dockerfile -t aml-api:worker .
```

API 이미지는 Java21·Python3.13을 포함하고 운영 모듈만 복사한다. 테스트 스크립트·로컬 설정·작업 데이터와 모델·추론 서버 코드는 포함하지 않는다. 추론 서버는 `backend/inference-server/README.md`대로 KubeSphere 서버에서 직접 실행한다.

## 2. 먼저 준비할 인프라 설정

인프라 담당자가 아래 Parameter Store 값을 **dev 재배포 전에** 준비한다. 배포 스크립트가 직접 조회하므로 EC2 역할의 해당 경로 읽기/복호화 권한도 필요하다. 정확한 경로는 `deploy/split/README.md`의 추론 대상 표를 따른다.

| Parameter Store | 내용 |
|---|---|
| `/aml/dev/inference/kubesphere/url` | EC2에서 접근 가능한 추론 서버 HTTPS 기본 주소. API 경로는 붙이지 않음 |
| `/aml/dev/inference/token` | 최소32자 무작위 공유 토큰, SecureString. 추론 서버의 `INFERENCE_TOKEN`과 동일 |

추론 서버 쪽 환경변수·상태 폴더·실행 방법은 `backend/inference-server/README.md`에 있다. EC2 API 역할에는 기존 S3 prefix의 입력/결과 GetObject·PutObject 권한이 필요하다. 추론 서버의 `INFERENCE_OBJECT_BASE_URL`은 실제 SDK 서명 URL과 scheme·host·prefix가 같아야 하며, URL의 서명 query는 출력·공유하지 않는다.

## 3. EC2 API 배포

dev는 EC2 두 대(프론트·백엔드)와 RDS 구성이며 `deploy/split/`만 쓴다. 절차는 [배포 안내](../../../deploy/split/README.md)를 따른다. 백엔드 EC2의 `deploy-dev.sh`가 `deploy.py`를 불러 위 Parameter Store 값을
`DEV_INFERENCE_API_URL/TOKEN`으로 주입한다. `deploy/split/backend/compose.dev.yaml`은 다음 값을 사용한다.

- `WORKER_MODE=demo`, `WORKER_PYTHON=/usr/local/bin/python`
- `WORKER_SCRIPT=/app/worker/analysis_entry.py`, `WORKER_TIMEOUT=PT120M`
- `STORAGE_DIR=/app/storage`, 새 볼륨 `aml-dev-api-storage`
- DB는 RDS의 `aml_dev_v3`. 접속 정보는 Parameter Store `db/*`에서 받아 Spring이 자식 프로세스에 전달

배포 중에 DB URL과 S3 prefix는 바꾸거나 초기화하지 않는다. V1이 바뀐 경우의 DB 재생성은 배포 안내의 "dev 업무 DB 재생성"을 따른다.
API 저장 볼륨은 새로 만들 때 이미지의 UID10001 권한으로 초기화된다. 빈 디렉터리로 덮어
마운트하는 환경에서는 UID/GID10001 쓰기 권한을 별도로 제공해야 한다.
EC2 IAM 역할 자격증명은 Python boto3에서도 접근 가능해야 한다. Java health 성공만으로
Python의 S3 권한까지 확인된 것은 아니다.

## 4. 실제 왕복 확인

1. KubeSphere HTTPS `/health`가200인지 EC2에서 확인한다. 인증서 신뢰·DNS·라우팅을
   확인하며 `--insecure`로 우회하지 않는다. 추론 API의 무인증 GET은401이어야 한다.
2. dev API `/actuator/health`가 UP인지 확인한다.
3. 아직 적재하지 않은 날짜라면 조작패널(`demo/README.md`)로 그 날짜의 원장 파일
   (`YYYY-MM-DD/ledger_YYYY-MM-DD.csv`)을 관리자 세션으로 올린다. 이미 적재된 날짜는409
   `DATE_ALREADY_LOADED`, 같은 파일은409 `DUPLICATE_FILE`이다. 재전송이나 DB 삭제를 반복하지 말고
   기존 uploadId/분석 작업을 조회한다.

4. 신규 테스트 분석을 등록하고 작업 상세를 조회한다. 서비스 접근에 별도 인증이 있다면
   기존 인증 절차로 얻은 헤더를 `$headers`에 설정한다.

```powershell
$headers = @{}
$job = Invoke-RestMethod -Method Post -Uri "$api/api/v1/batch-jobs/analysis" -Headers $headers
$detail = Invoke-RestMethod -Uri "$api/api/v1/batch-jobs/$($job.jobId)" -Headers $headers
$detail | Select-Object jobId, status, currentStage, errorCode
$detail.models | Format-Table modelKind, phase, status, remoteStatus, errorCode, actionRequired
```

조회는 몇 초 뒤 반복한다. 같은 날 작업이 이미 있으면 신규 등록409가 발생한다.
`GET /api/v1/batch-jobs?type=ANALYSIS`로 실제 작업 ID·실패 단계를 확인하고 FAILED 작업만
`POST /api/v1/batch-jobs/{jobId}/resume`한다. 완료 작업을 다시 분석하지 않는다.

5. 두 모델이 `DONE/SUCCEEDED`이고 상위가 `COMPLETE/COMPLETED`까지 도달했는지 확인한다.
   ALERTS는 고정 입력에서 블록 근거를 구성·저장한 뒤 완료한다. 의심 씨앗0건은 Alert0건으로 정상 완료한다.
   `ALERT_ASSIGNEE_UNAVAILABLE`이면 실제 L1 사용자 등록이 필요하다. `PIPELINE_NOT_CONFIGURED`는
   정상 완료 경계가 아니라 워커 설정 오류다. 공개 점수·Alert API는 전체 완료 전 결과를 숨긴다.
   완료 후 `GET /api/v1/alerts?jobId={jobId}`, 상세 `/{alertId}`, `/{alertId}/versions`,
   `/{alertId}/graph`를 확인한다. jobId는 최신 공개 근거 버전의 생성 작업 기준이다.
6. DB 확인 권한이 있는 담당자는 실제 jobId를 넣어 아래 읽기 전용 SQL로 검증한다.

```sql
SELECT model_kind, phase, status, error_code
FROM analysis.model_tasks
WHERE run_id = (SELECT current_run_id FROM analysis.jobs WHERE job_id = :job_id);
SELECT stage, completed FROM analysis.stage_results
WHERE run_id = (SELECT current_run_id FROM analysis.jobs WHERE job_id = :job_id);
SELECT count(*), min(score_pct), max(score_pct) FROM analysis.scores
WHERE run_id = (SELECT current_run_id FROM analysis.jobs WHERE job_id = :job_id);
```

## 5. 재기동 확인의 경계

- 배포 후 유휴 추론 서버를 같은 상태 폴더로 재기동하고 health 및 기존 요청의 GET 조회를
  확인한다. 진행 중 모델을 강제 종료하는 테스트와 분리한다.
- 백엔드는 분석 실행을 취소하지 않는다(정정이 없으므로). 운영 상태를 SQL로 임의 수정하지 않는다.
- 이번 패키징만으로 GNN 추론, 콜백, 독립 비동기 실행 슬롯 또는 원격 최종
  실패의 새 회차 재개가 완성된 것은 아니다.


## 맥락 조회·Alert 단계

`analysis_entry.py --stage ALERTS`는 `alerts/alert_pipeline.py`를 호출한다. Spring FREEZE_INPUT이
TARGET와 cutoff까지 적재된 원장 파일의 전체 CONTEXT·기존 점수·날짜별 적재 여부를 동결한다.
실행 경로는 `alerts/alert_pipeline.py → alerts/block_graph.build_block_graphs` 하나다. Alert 구성은 새 씨앗에서 출발한다
(`alerts/alert_scope.py`): 그날 가장 이른 TARGET보다 60일(`WINDOW_DAYS`) 앞부터의 고정 입력만 읽고, 창 시작+기간 상한 이후의
씨앗만 묶으며, 그 범위에 닿는 OPEN Alert만 고정점으로 넣고, 그래프가 닿은 Alert와 직전 완료 실행 이후 멤버 사실이 바뀐 OPEN Alert만
계획한다. 계좌 UUID는 내부 정수 코드로
변환하고 실제 거래 ID·UTC microseconds·USD 환산 금액(마이크로 단위)을 보존한다. 과거 점수는 원래 실행의 임계값을 적용한다.
그다음 묶기 전에 씨앗을 보강한다(`alerts/seed_promotion.py`). 이진 모델 spec에 `ALERT_SEED_LOW`·`ALERT_CHAIN_FLOOR`가 있을 때만 하며, 매 실행 창의 저장된 점수로 새로 판단한다.
① 이중 임계값: 점수가 `ALERT_SEED_LOW` 이상이고 씨앗과 계좌를 공유하는 거래를 씨앗으로 올린다. ② 금액 비율 연결: 씨앗(①로 올린 거래 포함)에서 받은 계좌가 7일 안에 받은 금액의 0.5~1.05배를 보낸 거래와, 보낸 계좌가 7일 안에 같은 비율로 받은 앞 거래를 6단계까지 따라가 씨앗으로 올린다. 점수가 `ALERT_CHAIN_FLOOR` 이상이고 금액을 아는 거래만 따라간다.
올린 씨앗은 점수가 임계값 미만이므로 근거 화면에서 의심 표시가 붙지 않는다. 올린 수는 아티팩트 `promotedSeedCount`, 계산 시간은 `timingsMs.seedPromotion`이다. 현재 값(0.1·0.01)은 이전 이진 모델로 Alert 생성기 연구(2026-11-04, HI-Small 조정·HI-Medium 시험)에서 정한 값을 임시로 쓴 것이며, 새 모델 결과를 본 뒤 다시 정한다.
Alert 생성 정책은 고정값이 아니라 그 분석에 고정된 Alert 생성 설정이다. Spring `rules.engine.AlertInputStep`이 ALERTS 단계에서 워커를 띄우기 직전에 적용 중인 설정을 `analysis.runs.alert_policy`(`{method,policyVersion,params}`)에 한 번 적고, `alerts/alert_policy.py`가 그것을 `BlockPolicy`로 바꿔 이 프로세스의 정책(`alert_pipeline.POLICY`)으로 둔다. `params`에는 화면에서 바꿀 수 있는 값만 들어 있고 나머지 필드는 기본값이다. 값이 전부 기본값이면 코드의 기본 정책(`block-pin-3`)을 그대로 쓰고, 하나라도 다르면 `policyVersion`(`alg-<지문 앞 12자>`)을 정책 이름으로 쓴다. 고정된 설정이 없는 run 은 기본 정책이다. 이 코드가 실행할 수 없는 설정(모르는 방식·값, 정책 검증 실패)은 기본값으로 돌아가지 않고 단계를 `WORKER_INPUT_INVALID`로 실패시킨다. 아래 수치는 기본 정책의 값이다.
씨앗은 모델이 고른 거래(점수 ≥ 임계값)와 씨앗 보강으로 올린 거래에 더해, THEN이 "Alert 생성"인 룰의 운영 적중의 근거 거래다(룰 씨앗). Spring `AlertInputStep`이 룰 일일 실행 뒤에 `analysis.runs.rule_seeds`(`{seeds:{거래:[룰 버전]}}`)에 한 번 고정하고, 워커는 입력 창 안의 것만 씨앗으로 쓴다. 룰이 고른 씨앗은 근거의 `seeds[]`에 `rules`를 갖고(룰만 고른 씨앗은 `ruleOnly:true`도), 모델만 고른 씨앗의 모양은 그대로다. 룰만 고른 씨앗은 모델 점수를 그대로 싣고(임계값 미만), 채점된 적이 없는 거래는 씨앗으로 올리지 않는다. 씨앗 보강은 룰 씨앗을 더하기 전에 모델 씨앗에서만 출발한다. 아티팩트에 `ruleSeedCount`(룰이 고른 씨앗)·`ruleOnlySeedCount`(그 가운데 룰만 고른 것)·`unscoredRuleSeedCount`(점수가 없어 뺀 것)가 남는다.
설정의 방식이 `SIMPLE_LINK`이면 블록 생성기 대신 `alerts/simple_link.py`가 묶는다. 같은 계좌(송금이든 수취든)에서 시간순으로 이웃한 두 씨앗의 간격이 `link_gap_us` 이하이면 잇고, 이어진 씨앗이 한 블록이다. 금액·방향은 보지 않는다(연구 기준선 `money_laundry_ai_` `gen_lib.link_by_account`와 같은 규칙). 서비스에서는 가까운 이웃부터 잇되 `core_max`·`span_max_us`를 넘기는 연결은 경계 연결로만 남기고, 앞뒤 `hub_window_us` 안 거래가 `hub_min_activity`건 이상인 계좌로는 잇지 않는다(0이면 끔). 기존 OPEN Alert는 블록 생성기와 같이 다룬다(고정 묶음은 씨앗을 유지하고 서로 합치지 않으며, 다른 정책의 묶음은 동결). 출력 모양은 블록 생성기와 같고 이은 두 씨앗마다 `SHARED_ACCOUNT` witness 하나가 남는다. CONNECTION·CONTEXT 멤버는 없다.
정책 `block-pin-3`(block-pin-2의 시간 상한을 늘린 것. 간격 7일·기간 14일은 실데이터 연구 범위를 덮는 넉넉한 상한이며, 합성 패턴에 맞춘 값이 아니다)은 씨앗 사이의 구조 관계(PASS·STAR_OUT/STAR_IN·RELAY·PATH·BRIDGE·CLOSURE·단독 모양)로 핵심을 만든다.
핵심은 씨앗과 연결 거래64건·기간336시간(14일) 이하이고, 이어지는 두 거래 간격은 168시간(7일) 이하다.
주변 거래는 CONTEXT 멤버로 붙인다. 핵심 계좌 전부의 [첫 핵심 거래−24시간, 마지막 핵심 거래+24시간] 거래 중 점수 0.01 이상(`context_score_min`)이며,
Alert당 최대 200건(`context_max`, 점수 높은 순, 넘으면 limits `CONTEXT_SELECTION`)이다. 점수는 씨앗 승격 때문에 이미 읽는 0.01 이상 점수(읽기 하한은
승격 하한과 `context_score_min` 중 작은 값)를 써서 새 SQL이 없고, 그 거래만 담은 계좌별 색인에서 이진 탐색하므로 바쁜 계좌의 나머지 거래는 훑지 않는다.
주변 거래는 구조 관계·씨앗·Alert 동일성에 쓰지 않는다. 근거의 `contextQuery`(초점 계좌·핵심 기간±24시간)는 별도 조회 조건으로 남아 있다. 구조 관계가 없는 씨앗은 발행하지 않고 사유(`unassignedReasons`)와 함께 아티팩트에 남겨 다음 실행에 재검토한다.
저의심비율 허브는512건/20% 기준으로 부채꼴 면과 통과 관계를 만들지 않는다.
상한·기간을 넘는 연결은 별도 Alert로 두고 `boundaryWitnesses`(BOUNDARY_* 링크)로 관계를 보존한다. 링크는 근거 지문에서 제외되며
매 실행 현재 값으로 교체된다. 기존 OPEN Alert는 씨앗·과거 핵심·채택 witness를 고정 입력으로 받아 같은 Alert가 이어서 자라고,
두 OPEN Alert를 한 그래프로 합치지 않는다. 핵심 멤버가 같고 witness만 다른 실행은 새 버전을 만들지 않는다.
다른 정책 버전으로 공개된 Alert는 동결한다(`frozenLegacyCount`). 같은 씨앗을 두 OPEN Alert가 소유한 비정상 상태는 먼저 생성된
Alert가 씨앗을 유지하고 생애주기가 병합·제안으로 정리한다(`duplicateOwnedSeedCount`).
검사위치2000만·관계20만 초과는 `WORKER_INPUT_INVALID` 오류로 종료하며 부분 공개하지 않는다.
근거 JSON에는 정책 전체와 `witnesses`·`contextQuery`를 저장한다. 패턴 정답·패턴 추론으로 모양을 강제하지 않는다.

OPEN의 추가 근거는 버전으로 보존한다. 종결·이관 사건에는 새 씨앗을 포함한 witness가 있을 때만 후속 Alert를 만들며, 연결 거래만 늘거나 관계만 바뀌거나 같은 근거가 반복되면 만들지 않는다.
기존 판정 대상은 변경하지 않는다. 신규 TARGET가0건이어도 기존 Alert 또는 동결 과거 점수가 있으면
모델을 재실행하지 않고 ALERTS에서 재검토한다. 새 정상 맥락만으로 과거 미소속 씨앗을 묶을 수 있다.
미등록·미수신·일부 보류와 정상 수신 후 연결 없음을 구분한다.

과거 버전 조회는 고정 거래·점수를 사용한다. 새 연결이 없으면 근거 버전을 복제하지 않고
coverage 검사만 남긴다. run/job이 모두 COMPLETED인 버전만 공개한다. 사용자 판정·이력·Episode 변경은 Spring review API가 담당한다. 실제 GNN 연결은 별도이며 현재 모델은 시연용이다. 상세 계약은 API.md §3·§9를 따른다.

동일 사건을 다른 run이 미완료 상태로 쓰고 있으면 `RUN_FENCED`로 차단한다. 동결 후 최신
완료 근거 버전이 바뀌어도 기존 동결 입력을 그대로 적용하지 않는다. 이 충돌은 같은 입력의
단순 resume으로 해결되지 않으며 경쟁 실행 정리와 새 스냅샷이 필요하다. 자동 재동결 정책은
구현하지 않았으므로 여러 분석 실행의 동시 사건 갱신을 정상 지원한다고 간주하지 않는다.

Alert 상태 조회는 `dataAsOf`(공개 근거의 수신 cutoff)와 `lastCheckedAt`(성공한 검사 시각)을 구분한다.
워커는 공개 계획과 체크포인트를 저장하고 Spring이 근거·coverage·checked_at을 완료 트랜잭션에서 공개한다. 재시도 시 성공한 검사 시각을 다시 쓰지 않는다.
API의 `forwardComplete`는 제거했다. Spring은 공개된 사건과 종결/병합 계보를 함께 동결한다.
Python 탐색 창은 각 씨앗에 고정되며 미래 수신 완료 플래그를 사용하지 않는다.

구 정책 근거가 있는 DB는 그대로 이어서 생성하지 않는다. 테스트 업무 데이터를 초기화한 뒤 재분석해야 한다.
구 생성기나 호환 분기를 배포하지 않으며 정책이 다른 근거를 만나면 저장 전에 명시적으로 거절한다.
사건 생애주기는 `alerts/alert_lifecycle.py`가 계획하고 `alerts/alert_plan_preparation.py`가 `analysis.alert_plans`에 저장한다. worker는 review 영역을 읽기만 하며, Spring `analysis.publish.AlertPublisher`가 ALERTS 완료 트랜잭션에서 공개 포인터·업무 범위·요약·이력·수신자를 함께 반영한다. 계획 payload는 Python/Java 간 동일 바이트 SHA-256 검증을 위해 canonical JSON TEXT로 저장한다.

계획 단계는 사건 전체의 상세 JSON을 동시에 보관하지 않고 역할·관계 색인을 유지한 뒤 작업별 문서를 읽는다. NOOP는 근거 JSON을 복사하지 않으며, 완료된 준비 단계 재시도에서는 그래프를 다시 계산하지 않는다. Spring은 전체 계획을 검증한 뒤 작은 묶음으로 읽어 같은 트랜잭션에서 공개한다. `timingsMs`의 `inputRead`, `candidateBuild`, `planPreparation`, `publication`은 각각 입력 읽기·그래프 구성·계획 준비·Spring 공개 작업 시간(ms)이다. 마지막 값은 트랜잭션 commit이나 전체 업로드 시간을 포함하지 않는다.

Spring 분석 완료 경로는 공개 상태 반영 후 `AnalysisRunService.refreshQueryStatistics()`로 조회 관련 테이블의 PostgreSQL 플래너 통계를 수집한다. 작은 jobs/runs 테이블이 autovacuum 임계에 도달하지 않는 시연 환경도 포함한다. API 응답 캐시를 생성하는 작업이 아니다.

열린 Alert 하나에 연결된 새 거래는 조사 중에도 자동 편입하고 기존 직원 판정/제외/역할은 유지한다. 새 거래만 PENDING이다. 조사 중 사건 병합·기존 근거 제거·점수 재평가는 제안이며, 종결/이관 사건은 고정 범위를 보존한다. 자동 추가 이력은 추가 거래 ID·시각·연결 이유·전후 버전을 보존하고 동일 근거 재실행에서는 중복 알림을 만들지 않는다. 생애주기 전체의 배포 준비 여부는 현재 검증 상태 문서를 따른다.

제안 수락은 원장 잠금 → review 잠금 → 업무 시각/영향 사건 잠금 순서를 사용한다. 일부 담당자의 동의만으로 공개하지 않고, 마지막 동의 시 현재 거래 상태와 점수 출처까지 다시 검사한다. 재평가로 근거가 빠져도 저장된 직원 판정을 EXCLUDED로 덮어쓰지 않는다. 현재 범위 투영에서 제외하고 API의 withdrawnMembers와 당시 근거 버전으로 보존한다.

이번 생애주기 변경은 공개 포인터·계획·계보·제안 테이블 및 현재 요약을 V1에 포함한다. **이전 V1을 사용하는 dev에는 코드만 덮어 배포할 수 없다.** 설정 백업/업무 DB 재초기화 → 새 이미지 기동/Flyway V1 → 설정 복원 → configure_analysis_db.py로 분석 역할 권한 재설정 → 전송/분석 순서다. 기존 SSM 값과 원문 보호 키는 유지한다. 로컬 이미지 검증은 AML_TEST_DOCKER와 AML_TEST_API_IMAGE를 설정하고 `tests/test_dev_inference_compose.py`를 실행한다. 이 검증은 실제 dev Compose를 임의 프로젝트/볼륨/네트워크로 격리해 사용하며 EC2나 S3를 변경하지 않는다.

### 대시보드 집계와 분석 역할

대시보드 조회 집계는 Spring의 `DashboardRefreshWorker`가 관리한다. Python의 적재/분석 쓰기는 DB statement trigger를 통해 같은 트랜잭션에 영향 component/거래일·사건 키 갱신 요청을 기록한다. 계산은 원본 커밋 후 백그라운드에서 수행하며 Python이 집계를 직접 갱신하거나 새 프로세스를 호출하지 않는다. 분석 역할의 ops 접근 금지는 유지한다. SECURITY DEFINER 트리거가 요청을 기록하므로 `analysis_permissions.sql`에 ops 쓰기 권한을 추가하지 않는다. 모델 점수 미공개/정정/공개 전환을 집계에서도 구분한다. 조회 API는 집계 작업을 실행하지 않는다.

대시보드 변경 확인은 기본5초이며 계산은 별도 최대2개 작업자에서 수행한다. PIPELINE(MODEL/REPORTS/DELIVERY)과 INVESTIGATION(CASES)은 독립 공개한다. 진행 중 영역은 다음 확인 차례에 중복 실행하지 않고 후속 변경을 DB에 남긴다. 해당 영역 실패는5~60초 재시도 대기를 적용한다. 실제 성공/실패/대기 상태는 ops.dashboard_refresh_state와 dashboard_dirty에서 확인한다.
