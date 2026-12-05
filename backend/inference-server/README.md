# 추론 서버

모델을 실행하는 서버다. 백엔드(backend/api-server)가 S3에 올린 입력을 받아 모델을 돌리고 결과를 S3에 올린다. DB에는 접속하지 않는다. 모델(가중치·실행 코드)은 이 폴더에만 있고 백엔드 이미지에는 들어가지 않는다.

| 위치 | 역할 |
|---|---|
| `inference_server.py` | 진입점. 요청 접수·상태 조회·취소 HTTP API |
| `inference_worker/` | 요청 상태 저장(SQLite)·재시도, 모델 실행 자식 프로세스, 모델 어댑터 |
| `models/` | 모델 폴더(`spec.py`·`model.py`)와 버전 → 모델 등록표 `registry.py` |
| `common/` | 백엔드와 같은 전송·오류·점수 검사 계약 사본. 백엔드 `worker/common/`의 같은 이름 파일과 내용이 같아야 한다(백엔드 테스트 `test_inference_view_contract.py`가 확인) |
| `MODEL_CONTRACT.md` | 모델 실행부와 서버 사이의 성공·실패 반환 규약 |

## 받는 입력

요청마다 같은 파일 묶음을 받는다(모델·피처가 바뀌어도 그대로). 파일 이름은 `<이름>.parquet`이고 manifest와 요청의 `input_urls`에 같은 이름으로 들어 있다. 예전 요청은 `targets`만 있다.

| 이름 | 내용 |
|---|---|
| `targets` | 판정 대상. 이진 모델은 거래 ID(`tx_id`. 시연 모델은 `tx_id, demo_value`), Alert 유형 모델은 Alert 번호(`alert_key`) |
| `alert_transactions` | Alert 유형 요청에만 있다. Alert별 핵심 거래(`alert_key, tx_id`: 씨앗·연결 거래, 문맥 거래 제외) |
| `transactions` | 그 실행의 고정 입력 거래 전체(대상+누적 문맥): tx_id, input_role, occurred_at(UTC), 은행·가명 계좌·가명 소유자 ID, 금액(정확한 소수), ISO 통화, 결제 형식 |
| `accounts` | 등장한 계좌별 은행 ID, 가명 소유자 ID, 엔티티 유형, 은행 국가(없으면 null) |

대상 ID만 쓰는 모델은 `calculate(targets, ...)`, 재료를 쓰는 모델은 `calculate_inputs(inputs, ...)`를 정의한다(`MODEL_CONTRACT.md`).

### 원장 사본(요청의 `replica`)

추론 서버는 백엔드 고정 입력 장부의 사본을 상태 폴더 `replica/`에 Parquet 조각들로 둔다(`inference_worker/replica.py`). 백엔드는 매일 바뀐 거래만 보내고, 새 거래만 있는 날은 사본에 조각 하나를 더한다. 이미 있는 거래가 바뀌거나 빠진 날은 사본을 조각 하나로 다시 쓴다. 모델은 사본의 잠금 안에서 실행되며, 사본을 읽는 방식은 모델이 정한다(`MODEL_CONTRACT.md`).

- 이진 모델 `multi_fraudgt18`은 사본에서 그날의 고정 입력 전체를 읽어 매 요청 피처를 처음부터 다시 계산한다(누적 상태를 두지 않는다). 요청마다 단계별 시간(재료 변환·모델 로딩·전처리·추론·전체)이 `replica/models/multi_fraudgt18/timings.jsonl`에 한 줄씩 남는다.
- Alert 유형 모델 `s14_alert_type`은 사본 Parquet에서 판정일마다 필요한 행만 DuckDB로 읽는다(핵심 거래 계좌 소유자들의 60일 거래). 요청마다 판정일별 Alert 수·읽은 거래 수·시간이 `replica/models/s14_alert_type/timings.jsonl`에 남는다.
- 그 밖의 모델(`USES_LEDGER`를 선언하지 않은 모델)은 지금처럼 그날의 고정 입력 전체(`transactions`, `accounts`)를 사본에서 받는다. 점수는 전체를 보낼 때와 같다.

- 요청의 `replica`: `{"mode": "full"|"delta"|"current", "base_seq": 정수, "seq": 정수, "rows": 정수}`. `seq`는 그 실행의 장부 위치(`analysis.runs.input_seq`)다.
- `full`(`base_seq` 0): 첫 실행이나 다시 맞출 때. `transactions`·`accounts`가 고정 입력 전체이고 `removed`는 비어 있다. 사본을 통째로 바꾼다.
- `delta`: `base_seq` 이후 새로 생기거나 바뀐 거래와 그 거래의 계좌, 그 사이 장부에서 빠진 거래 ID(`removed`)만 온다. 사본이 정확히 `base_seq`에 있을 때만 반영하고, 아니면 `REPLICA_MISMATCH`로 끝낸다. 백엔드는 이 답을 받으면 그 모델만 전체 입력을 새 요청으로 다시 보낸다. 같은 실행의 다른 모델이 이미 그 위치를 반영했으면 그대로 쓴다.
- `current`(`base_seq` = `seq`): 재료 파일 없이 사본이 이미 그 위치에 있을 때만 쓴다. 같은 실행의 이진 요청이 사본을 옮긴 뒤 보내는 Alert 유형 요청이 쓰며, 사본이 다른 위치면 `REPLICA_MISMATCH`로 끝나고 백엔드가 전체 입력으로 다시 보낸다.
- 사본이 지워지거나 깨져도 다음 요청이 `REPLICA_MISMATCH` → 전체 재전송으로 다시 만든다. 같은 상태 폴더는 한 서버만 쓴다.
- 디스크: 이진 모델 전처리는 요청마다 임시 폴더(`TMPDIR`, 기본 `/tmp`)에 거래 수에 비례하는 DuckDB 작업 파일을 만들고 끝나면 지운다.
- 전체 재전송 파일은 누적 이력만큼 크다. 파일당 입력 한도는 `INFERENCE_MAX_INPUT_BYTES`(기본 256MB)로 조정한다.

## 등록된 모델

| 폴더 | 버전(모델 / 피처) | 쓰는 곳 |
|---|---|---|
| `models/demo_random` | `demo-random-v1` / `demo-input-v1` | 시연·테스트용 임의 확률(이진, Alert 유형) |
| `models/multi_fraudgt18` | `fraudgt18_e276_v1` / `materials-v1` | 이진 모델. 팀원 Multi-FraudGT 18종(epoch 276, GNN 하나). `fgt18.py`는 전달 노트북의 코드 셀 그대로, `assets/`·`weights/`는 전달본 그대로다. `model.py`가 재료 → 전달 입력 표 변환과 대상별 점수를 맡는다. 거래 ID는 tx_id 순서대로 0부터 다시 매겨 넘긴다(전달 코드는 2^31 미만 ID를 요구하고 순서만 쓴다). 그래프와 계좌 피처는 고정 입력의 마지막 날 마감 기준이다. 내용이 완전히 같은 거래는 전달 코드가 하나(가장 작은 ID)만 남기고, 나머지는 그 거래의 점수를 받는다. 점수는 같은 묶음(2,048건)의 다른 대상에 따라 달라질 수 있어 묶음 크기·seed는 `spec.py`에 고정. 가중치 무결성은 `weights/model_config.json`의 SHA-256으로 확인 |
| `models/s14_alert_type` | `et-s14-train-v1` / `alert-ledger-v1` | Alert 유형 모델. 팀원 ExtraTrees S14-train(6유형, 관련도 LightGBM + 326개 피처). `baseline326/`는 전달본 그대로(SHA-256을 `spec.py`로 확인), `model.py`가 Alert별 판정일(최근 핵심 거래의 날)·14일 핵심 거래 최근 64건·60일 원장을 전달본 원장 모드와 같게 만든다. 서비스 장부는 원본 날짜 +364일이라 모델 안에서 364일 당긴다(판정일 한계 2022-08-01~2023-01-29). 결과 열은 `alert_key`와 유형 코드 6개(FAN_OUT, FAN_IN, CYCLE, SCATTER_GATHER, GATHER_SCATTER, RANDOM). Windows에서는 LightGBM이 scikit-learn의 OpenMP를 쓰므로 scikit-learn을 먼저 불러온다. Linux에는 `libgomp1`이 필요하다 |

## 실행 (공유 추론 서버)

KubeSphere 서버에서 이 폴더를 그대로 두고 Python 3.13 환경으로 실행한다. 이미지 빌드나 레지스트리는 쓰지 않는다.

```bash
python -m pip install -r requirements.txt
# torch는 장치에 맞는 빌드를 먼저 설치한다(CPU 예). GPU 서버는 CUDA 빌드 index URL을 쓴다.
python -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.10.0
# pyg_lib은 PyPI에 없다. torch 빌드에 맞는 PyG 색인에서 받는다(CPU 예. CUDA 12.6이면 +cu126).
python -m pip install pyg_lib==0.8.0 -f https://data.pyg.org/whl/torch-2.10.0+cpu.html
python -m pip install -r requirements-models.txt
python -B inference_server.py
```

| 환경변수 | 값 |
|---|---|
| `INFERENCE_TOKEN` | 최소 32자 공유 토큰. 개발 백엔드의 Parameter Store `/aml/dev/inference/token`과 같은 값 |
| `INFERENCE_OBJECT_BASE_URL` | 실제 S3 Presigned URL과 scheme·host·prefix가 같은 기본 URL, 끝 `/` 필수. 예 `https://<bucket>.s3.<region>.amazonaws.com/<prefix>/` |
| `INFERENCE_STATE_DIR` | 재시작 후에도 유지되는 폴더(SQLite 상태·입출력 캐시·서명 URL 저장). 공개 경로로 노출하지 않음 |
| `INFERENCE_BIND` / `INFERENCE_PORT` | 기본 `127.0.0.1` / `8090`. 앞단 HTTPS 프록시 연결 방식에 맞게 지정 |
| `MULTI_FRAUDGT18_DEVICE` | 이진 모델 실행 장치. 기본 `cpu`, GPU면 `cuda`. 팀원 검증은 CPU에서 했다 |
| `MULTI_FRAUDGT18_THREADS` / `MULTI_FRAUDGT18_MEMORY_LIMIT` | 이진 모델 전처리(DuckDB)·CPU 연산 스레드 수와 DuckDB 메모리 한도. 기본 `2` / `2GB` |
| `INFERENCE_MAX_INPUT_BYTES` | 입력 파일 하나의 최대 바이트. 기본 268435456(256MB). 원장 사본을 전체로 다시 만들 때 누적 이력이 이보다 크면 올린다 |

- 한 번에 하나만 실행한다. 같은 상태 폴더를 두 서버가 함께 열지 않는다.
- `GET /health`가 `{"status":"UP"}`이면 정상이다. 외부에는 기존 HTTPS 프록시로만 노출한다.
- 토큰을 명령 인수·커밋·채팅에 복사하지 않는다. DB 접속 정보나 AWS 장기 접근키는 필요 없다.
- 서버를 내렸다 올릴 때는 실행 중인 모델을 멈춘 뒤 같은 상태 폴더로 올린다. 계산 도중 서버가 꺼졌다 다시 켜지면 그 요청은 `RECOVERY_REQUIRED`가 된다. 계산 프로세스는 요청 폴더의 `compute.lock`을 잡고 있으므로, 서버는 그 잠금이 풀린 것(프로세스 종료)을 확인하면 `WORKER_SHUTDOWN` 실패로 바꾼다(기동 때와 5초마다). 그 뒤에만 백엔드가 같은 요청의 다음 회차를 보낼 수 있다.
- 터미널을 닫아도 서버가 꺼지지 않게 띄운다. 예: `set -a; . ./.env; set +a; setsid nohup .venv/bin/python -B inference_server.py >> <로그 폴더>/server.log 2>&1 < /dev/null &`. 파드가 재시작되면 다시 띄워야 한다.
- 개발 백엔드는 이 서버만 쓴다(`deploy/split/README.md`의 `dev_inference_target`). 서버가 꺼져 있으면 개발 분석은 추론 단계에서 기다린다.

## 로컬 데모

`backend/api-server/demo/compose.demo.yaml`의 `inference` 서비스가 이 폴더의 `Dockerfile`로 컨테이너를 만든다.

## 테스트

이 폴더에서 `python -B -m unittest discover -s . -p "test_*.py"`로 실행한다.
