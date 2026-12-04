# Streamlit 시연 화면과 조작패널

기존 백엔드 API의 분석 작업 → 의심 거래 → Alert 상세·버전·그래프를 조회한다.
DB 직접 조회, 가짜 완료 상태, 화면 자체 점수 계산은 하지 않는다.
app.py는 조회 전용이다. control_panel.py는 발표자용 로컬 조작패널이며 원장 업로드 API와 분석 API를 호출한다.

## 로컬 전체 실행 — 권장

Docker Desktop을 실행한 뒤 이 디렉터리에서 PowerShell로 시작한다. 호스트 Python 설치는 필요 없다.

```powershell
./demo.ps1 -Action start -DataDir '<준비된 날짜별 원장 파일의 상위 폴더>'
./demo.ps1 -Action status
./demo.ps1 -Action stop
```

시작하면 조작패널 http://127.0.0.1:8502 를 연다. 결과 조회는 http://127.0.0.1:8501 이다. API는 localhost:8080이며 EC2·AWS에 연결하지 않는다. 첫 실행은 이미지 빌드 시간이 필요하다. 브라우저 자동 열기를 생략하려면 `-NoBrowser`를 추가한다.

PostgreSQL, S3 호환 MinIO, 더미 추론 워커, Spring, 두 화면을 함께 실행한다. 원본 파일은 읽기 전용으로 연결하고 조작패널에서는 `/data-input`으로 보인다. 은행·계좌·소유주는 원장 파일을 적재할 때 함께 등록된다.

`stop`은 컨테이너만 내린다. DB, 업로드·입출력 파일, 추론 상태, 작업 파일, 암호화 키는 `aml-demo_` 접두 Docker 볼륨에 보존된다. 같은 명령으로 다시 시작하면 이어서 조회할 수 있다. Docker Desktop에서 이 볼륨을 삭제하면 해당 데이터가 사라지므로 유지한다. 이 구성은 백업을 대신하지 않는다. 조작패널 세션의 진행 이력은 서버 데이터와 달리 재시작 시 초기화된다.

로컬 키·TLS 인증서는 준비 컨테이너가 전용 볼륨에 생성하며 기존 키를 재사용한다. 키가 일부 유실되면 새 키로 조용히 교체하지 않고 시작을 중단한다. 실제 모델 대신 시연 더미를 사용한다. 포트는 loopback에만 공개하며 신뢰된 개인 PC용이다.

이 Compose에서만 `APP_INGEST_SCHEDULED_ENABLED=false`로 예약 분석 등록을 끈다. 조작패널 트리거를 사용하며 검수·분석·재시도·복구는 그대로 실행한다. 일반 서버의 기본 예약 동작은 유지한다.

포트가 사용 중이면 시작 전에 `AML_DEMO_API_PORT`, `AML_DEMO_VIEW_PORT`, `AML_DEMO_CONTROL_PORT` 환경변수로 변경한다. 변경된 포트는 출력되는 주소를 사용한다. 실패하면 `status`로 서비스 상태를 확인하며, 재실행은 저장 데이터를 초기화하지 않는다.

## 조작패널 — 별도 서버에 수동 연결

같은 AML Python 환경에서 demo 디렉터리를 기준으로 실행한다:

```powershell
$env:AML_DEMO_API_URL = 'http://127.0.0.1:8080'
$env:AML_DEMO_DATA_DIR = '<준비된 날짜별 원장 파일의 상위 폴더>'
python -m streamlit run control_panel.py --server.address 127.0.0.1 --server.port 8502 --browser.gatherUsageStats false
```

브라우저에서 http://127.0.0.1:8502 에 접속한다. 데이터 폴더는 화면에서도 지정할 수 있다. 구조는 `YYYY-MM-DD/ledger_YYYY-MM-DD.csv`(날짜당 원장 파일 하나)이며 파일은 읽기만 한다. 추가 패키지는 필요 없다.

- ‘진행 기간’ 슬라이더의 양끝으로 날짜 범위를 고르고, ‘백필 / 분석 경계’ 슬라이더로 나눈다. 경계 날짜까지는 백필(파랑), 다음 날부터는 분석(주황)으로 표시된다. ‘▶ 전송 → 백필 n일 → 분석 m일 자동 재생’ 한 번으로 날짜순 전송·적재 후 백필 또는 분석 완료를 기다리고, 지정한 초만큼 쉰 뒤 다음 날짜로 간다. 경계를 ‘백필 없음’으로 두면 모두 분석한다.
- 백필은 전송·적재·분석 입력 고정만 하고 점수·Alert는 만들지 않는다. 그 거래는 이후 분석의 이력으로만 쓰인다. 분석을 한 번이라도 한 뒤에는 서버가 백필을 거절한다.
- 하루만 따로: 진행 기간을 하루로 좁힌 뒤 ‘하루만 따로 실행’에서 ‘선택 날짜 전송만’ 또는 ‘선택 날짜 분석만’.
- ‘현재 날짜 완료 후 일시정지’는 실행 중인 날짜를 취소하지 않는다. 같은 세션에서 자동 재생을 다시 누르면 완료한 날짜는 건너뛴다.
- 실패하면 다음 날짜로 넘어가지 않는다. 실패 원인을 해결한 뒤 작업 ID로 ‘실패 작업 재개’를 요청한다. 자동 재생 재시도는 이미 받은 작업 ID를 재사용한다.

백엔드는 `local` 프로파일과 별도 시연 DB·저장소·추론 더미가 준비돼 있어야 한다. 패널은 서버나 DB를 생성·초기화하지 않으며 데이터 삭제 버튼도 없다. 원격 주소 제어는 허용하지 않는다.

트리거는 예약 시각 대기만 생략한다. 거래 기준일 다음 날을 분석 구분 날짜로 쓰고 실제 수신 cutoff는 요청 시각으로 남긴다. 다음 날짜 파일을 미리 모두 전송하지 않는다. 적재 중 파일은 기존 WAIT_INGEST로 기다리고, 오류는 기존 실패 경로를 따른다. 전체 처리 시간은 실제 연산·저장 시간에 따라 달라진다.

패널의 진행 이력은 세션 메모리다. 새로고침/프로세스 재시작으로 세션을 잃었거나 전송 응답이 불명확하면 표시된 uploadId/jobId와 조회 화면에서 서버 상태를 먼저 확인한다. 무조건 재업로드하면 기존 중복 거절을 받는다. 패널 프로세스를 종료해도 이미 서버에 접수한 작업을 취소하지 않는다.

## 결과 조회 화면

AML Python 환경에서 설치한 뒤 이 디렉터리에서 실행:

```powershell
python -m pip install -r requirements.txt
$env:AML_DEMO_API_URL = 'http://127.0.0.1:8080'
python -m streamlit run app.py --server.address 127.0.0.1 --server.port 8501 --browser.gatherUsageStats false
```

명령의 python은 활성화한 AML 환경의 인터프리터를 뜻한다. 종료는 Ctrl+C.
백엔드 주소는 UI에서도 설정할 수 있다. 원격 주소는 HTTPS, 로컬은 HTTP도 지원한다.
Cloudflare 인증이 있으면 CF_ACCESS_CLIENT_ID/CF_ACCESS_CLIENT_SECRET 환경변수로 제공한다.
시크릿을 파일에 커밋하지 않는다. 인증 환경변수가 있으면 AML_DEMO_API_URL로 지정한 주소만 조회한다.
다른 서버에 연결할 때는 인증 환경변수를 제거하거나 해당 서버의 인증정보와 주소를 함께 재설정한다.
동시 사용자 서비스가 아닌 신뢰된 운영자의 로컬 시연 도구다.

백엔드가 실행 중이어야 하며 완료된 분석 결과가 있어야 상세를 볼 수 있다.
이 화면은 example.com이나 미구성 추론 연결을 완성하지 않는다.
로컬 E2E 실행기는 끝나면 서버를 정리하므로 상시 서버로 사용할 수 없다.
모델 버전에 demo가 있으면 더미로 표시하고, 그 외는 출처 확인 필요로 표시한다.
저장된 Alert 근거와 거래별 점수를 표시한다. 탐색 한도는 내부 진단 자료로 유지하고 사용자 경고로 표시하지 않는다. 직원 조사·판정은 웹 화면(frontend/web-app)에서 한다. 이 화면도 STAFF 또는 ADMIN으로 로그인한 뒤 조회한다.

검증: `python -m unittest discover -s tests -v` (이 디렉터리 기준).


## 서버 세션 로그인·테스트 계정 등록

결과 조회 화면은 STAFF 또는 ADMIN으로 로그인하고, 조작패널은 ADMIN으로 로그인한다. 회원가입은 없다. 로컬 데모는 seed 단계에서 비밀번호가 없는 초기 계정(admin, l1a, l1b, l2a, l2b)에 시연용 비밀번호 `1234`를 넣는다. 이미 비밀번호가 있는 계정은 바꾸지 않는다. 비밀번호가 없는 계정은 로그인·신규 자동 배정 대상이 아니므로, 로컬 데모 밖(dev 등)에서는 아래처럼 직접 등록한다. 기존 사용자명 l1a/l2a도 역할은 모두 STAFF다.

1. 호스트의 Python 환경에서 `password_hash.py`를 실행한다. 비밀번호를 두 번 숨김 입력하면 Spring 호환 해시만 출력한다. Python이 없으면 실행 중인 로컬 demo UI 컨테이너에서 다음 명령으로 생성할 수 있다(저장소 루트 PowerShell):

```powershell
docker compose -p aml-demo -f ./backend/api-server/demo/compose.demo.yaml exec -it view python /workspace/backend/api-server/demo/password_hash.py
```

평문 비밀번호를 SQL이나 명령행 인수에 쓰지 않는다.

2. 관리자 DB 도구에서 사용자명·표시 이름·해시를 대입하여 등록한다. 아래 `<생성한 해시>`는 실제 해시로 교체한다.

```sql
INSERT INTO core.users(username,name,role,password_hash)
VALUES ('demo-staff','시연 직원','STAFF','<생성한 해시>');
INSERT INTO core.users(username,name,role,password_hash)
VALUES ('demo-admin','시연 관리자','ADMIN','<별도로 생성한 해시>');
-- 기존 계정에 로그인 비밀번호를 설정할 경우 사용자명 하나를 지정한다.
-- UPDATE users SET password_hash='<생성한 해시>' WHERE username='l1a';
```

API 연동: API.md §5의 CSRF 조회 → form 로그인 → CSRF 재조회 → 쿠키·CSRF 포함 요청 순서다. dev는 HTTPS 쿠키, local은 loopback HTTP 쿠키다. 서버 재시작·30분 유휴 후 재로그인하며 재생 중 인증 만료가 발생하면 실패를 표시하고 다음 날짜로 넘어가지 않는다. 직접 EC2 배포·FE 프록시 왕복 검증은 로컬 자동 테스트와 별개다.


### dev 관리자 API 확인 (PowerShell)

배포와 계정 등록 후 실행한다. HTTPS dev 주소를 사용하며 자격 증명은 대화식으로 입력한다. 아래는 로그인·현재 사용자 확인만 수행하며 데이터는 변경하지 않는다.

```powershell
$apiBase = 'https://dev.aiaml.co.kr'
$credential = Get-Credential -Message 'DB에 등록한 시연 계정'
$csrf = Invoke-RestMethod "$apiBase/api/auth/csrf" -SessionVariable amlSession
Invoke-RestMethod "$apiBase/api/auth/login" -Method Post -WebSession $amlSession `
  -ContentType 'application/x-www-form-urlencoded' `
  -Headers @{'X-CSRF-TOKEN'=$csrf.token} `
  -Body @{username=$credential.UserName; password=$credential.GetNetworkCredential().Password}
$csrf = Invoke-RestMethod "$apiBase/api/auth/csrf" -WebSession $amlSession
Invoke-RestMethod "$apiBase/api/me" -WebSession $amlSession
Invoke-RestMethod "$apiBase/api/auth/logout" -Method Post -WebSession $amlSession `
  -Headers @{'X-CSRF-TOKEN'=$csrf.token}
Remove-Variable credential,csrf,amlSession
```

변경 API를 실행하려면 로그아웃 전에 같은 WebSession과 새 CSRF 헤더를 사용한다. 관리자의 업무 시각 설정·분석 트리거도 동일한 인증 경계를 사용하며 원장 적재 완료 조건을 우회하지 않는다.

## 배포된 dev 서버 조작패널

로컬 PC에서 패널만 실행하고 파일은 dev의 업로드 API가 발급한 S3 URL로 보낸다. 업무 시각·분석·결과 저장은 EC2의 dev 백엔드와 DB에서 처리한다. 이 실행에는 로컬 Docker가 필요 없고, Python 환경에 위 requirements.txt의 Streamlit·httpx가 설치되어 있어야 한다. 기존 로컬 Docker 시연 명령은 그대로 사용한다.

저장소 루트의 PowerShell에서 실행한다. 아래 Python 명령 경로와 데이터 폴더는 자기 환경에 맞게 바꾼다. 아이디·비밀번호는 인수로 넣지 않는다.

```powershell
& '<AML Python 실행 파일>' -X utf8 -B '.\backend\api-server\demo\dev_control.py' --api-url 'https://dev.aiaml.co.kr' --data-dir '<날짜별 원장 파일의 상위 폴더>'
```

Cloudflare Access로 보호된 dev는 실행 명령 끝에 `--cloudflare`를 추가한다. Cloudflare **Service Token의 Client ID·Client Secret**을 먼저 숨김 입력하고, 이어서 ADMIN 계정을 입력한다. 서비스 토큰은 ADMIN 비밀번호나 브라우저 로그인 비밀번호와 다르다. 해당 토큰의 접근 정책이 `/api/v1/ledger-uploads/*`, `/api/auth/*`, `/api/me`, `/api/v1/demo/*`, `/api/v1/batch-jobs/*`에도 적용되어야 한다.

`--cloudflare`를 생략하면 `CF_ACCESS_CLIENT_ID`·`CF_ACCESS_CLIENT_SECRET` 환경변수를 읽는다. 두 값 중 하나만 설정되거나 헤더 형식이 잘못되면 요청 전에 거절한다. 숨김 입력 방식은 환경변수를 생성하지 않는다. 토큰은 dev API에만 전달하고 S3 PUT이나 리다이렉트 목적지에는 전달하지 않는다. 브라우저의 Cloudflare 로그인 상태는 Python 프로세스에 공유되지 않는다. 302이면 API 계정 비밀번호를 바꾸기 전에 Access 토큰/접근 정책을 확인한다.

1. 터미널에서 dev DB에 등록한 ADMIN 아이디와 비밀번호를 입력한다. 비밀번호는 숨김 입력한다. 인증과 업무 시각 API 조회가 성공하면 `http://127.0.0.1:8502`를 연다. 포트가 이미 사용 중이면 기존 패널을 종료하거나 `--port 8503`을 지정한다.
2. 브라우저에는 로그인 창 없이 조작패널이 열린다. 서버·파일 경로는 시작 시 지정한 값으로 고정된다. ADMIN 자격 증명은 해당 Python 프로세스 메모리에서만 유지하며 파일·환경변수·명령행·브라우저 저장소에 보관하지 않는다. 인증 만료 응답이 확인된 경우에만 한 번 재로그인·재요청한다. 네트워크 오류·타임아웃·권한 거절·처리 조건 충돌은 자동 반복하지 않는다.
3. 진행 기간과 백필/분석 경계를 정하고 **▶ 전송 → 백필 n일 → 분석 m일 자동 재생**을 누르면 날짜순으로 `업무 시각 설정 → 해당 날짜 원장 파일 전송·적재 → 백필 또는 분석 요청 → 완료 대기 → 다음 날짜`를 실행한다. 날짜·파일 진행률과 uploadId/jobId가 표시된다. 다른 탭에서 열어도 같은 프로세스의 재생 상태를 공유하고 동시에 두 재생 작업을 실행하지 않는다.
4. 업무 시각은 거래일 다음 날 09:00 KST로 전진하며 수동 지정이 더 미래이면 유지한다. **시연 업무 시각 설정**에서 수동 조정할 수 있다. 서버의 과거 이동 금지·실행/복구 대기 작업 제한은 유지된다. 이미 실제 시각으로 분석한 DB에서 최초 과거 업무 시각 설정이 거절되면 패널로 우회할 수 없다. 초기화는 별도로 결정하며 이 프로그램이 수행하지 않는다.
5. 날짜 전송만·분석만·실패 작업 재개도 가능하다. **현재 날짜 완료 후 일시정지**는 진행 중 날짜를 끝내고 다음 날짜 진입을 멈춘다. 결과는 배포된 서비스 화면에서 조회한다.
6. 작업 완료 또는 일시정지 완료를 확인한 뒤 터미널에서 **Ctrl+C**로 종료한다. 실행 중 종료하면 현재 날짜 처리가 끝날 때까지 종료가 지연될 수 있다. 브라우저 탭만 닫으면 프로세스와 작업은 계속된다. 종료 시 로그아웃을 시도하고 자격 증명 참조를 해제한다.

이미 적재된 날짜를 다시 보내면 `409 DATE_ALREADY_LOADED`로 거절된다. 큰 날짜 파일(2022-09-01 원본 기준 약 870MB)은 적재에 수십 분이 걸린다. STAFF 시연 계정과 추론 환경 등 기존 분석 실행 조건도 준비되어 있어야 한다.

패널의 전송 완료 기억·재생 목록은 메모리에 있으므로 프로세스 재시작 시 초기화된다. S3 파일·DB·업무 시각·분석 작업은 유지된다. 응답을 잃었거나 패널을 재시작했다면 서비스의 업로드/분석 상태를 확인한 뒤 진행한다. 동일 파일 재전송을 복구 수단으로 반복하지 않는다. 시연을 처음부터 다시 진행할 때는 아래 초기화 기능을 사용한다.

자동 검증은 `tests/test_dev_control.py`의 HTTP 대역 및 Streamlit AppTest로 수행한다. 실제 dev 로그인·S3 업로드·EC2 분석 왕복은 별도 실환경 검증이다.


### DB·관련 파일 초기화

일반 직원은 사용할 수 없고 ADMIN 서버 세션·CSRF가 필요하며 prod에서는 차단한다.

1. 전송·분석을 끝낸 뒤 **시연 데이터 초기화 → 초기화 대상 확인**을 누른다.
2. 삭제 건수를 확인하고 `시연 데이터 초기화`를 입력한다. **DB 및 관련 파일 초기화**를 누른다.
3. DB 초기화 후 파일 정리 진행률이 표시된다. **DB 및 관련 파일 초기화 완료**가 나올 때까지 기다린다.
4. 업무 시각을 원하는 시연 시작일로 설정한 뒤 원래 PC CSV를 다시 전송한다. 기존 패널의 전송 완료 기억·jobId도 초기화되어 처음부터 재생할 수 있다.

초기화 대상 확인의 삭제 건수는 PostgreSQL 통계의 추정 행 수다(한 번도 통계를 만들지 않은 테이블만 정확히 센다). 정확히 세면 대상 테이블 전체를 읽어 데이터에 비례해 느려지고, dev 16일치에서 92초가 걸려 nginx 60초 제한에 HTTP 504가 났다. 확인 뒤 데이터가 바뀌었는지는 업로드·거래·분석 작업·Alert·Episode·조사 이벤트의 최대 번호와 업무 시각 revision으로 판단한다. 패널은 이 두 요청을 60초까지 기다린다.

삭제: 원장 업로드·가명 계좌/소유주·거래·피처·점수·분석 작업/입력/결과·Alert/Episode·조사 이력·업무 시각. 보존: PC CSV, STAFF/ADMIN 계정과 비밀번호, 적재 때 등록된 은행, 환율, 스키마와 Flyway 이력, 초기화 접수/파일 정리 기록. ID 시퀀스를 되감지 않는다.

실행·예약·재시도·수신 처리 중 작업이나 종료 미확인 추론 요청이 있으면 삭제 전에 거절한다. 유효한 업로드 URL도 만료될 때까지 기다려야 한다(업무 시각이 아닌 실제 시각 기준). 파일을 지운 뒤 같은 URL로 재업로드되는 일을 방지하기 위한 조건이다. 실패한 작업이라도 원격 추론이 끝났는지 불명확하면 먼저 취소/종료를 확인해야 한다.

S3는 현재 DB에서 식별한 업로드 객체와 개별 추론 요청의 requests/results 경로만 정리한다. 버킷 전체·다른 환경·DB에 기록되지 않은 과거 고아 파일은 삭제하지 않는다. 버전 관리 버킷의 과거 버전은 영구 삭제하지 않으며 현재 객체를 삭제한다. EC2 역할에 대상 환경 경로의 `s3:DeleteObject`, 추론 경로 목록 확인을 위한 `s3:ListBucket` 권한이 필요하다. `DeleteObjectVersion`/`ListBucketVersions`는 사용하지 않는다.

S3 실패 시 **DB 초기화 완료 / 파일 정리 실패**로 표시한다. 권한·저장소 설정을 확인하고 **파일 정리 계속/재시도**를 누르면 남은 대상만 처리한다. API/패널 재시작 후에도 DB에 기록한 대상을 다시 조회할 수 있다. 파일 정리는 패널이 열린 동안 진행되며 패널을 닫았다면 다음 실행에서 계속 버튼을 누른다. DB를 다시 초기화할 필요가 없고, 파일 정리가 남아 있으면 패널의 전송·분석·시각 변경과 새 초기화가 차단된다. 초기화 요청의 응답이 유실됐어도 같은 requestId로 재요청하면 새 데이터를 삭제하지 않고 기존 접수 결과를 반환한다.

검증: PostgreSQL17 통합 테스트·인증/CSRF·S3 SDK 대역·패널 AppTest. 실제 AWS 삭제 권한과 배포 환경 삭제는 별도 확인하며 코드 테스트만으로 실서버 초기화 완료라고 판단하지 않는다.


### 분석 상태 조회의 일시적 통신 실패

자동재생 중 분석 상태 GET이 타임아웃/연결 오류 또는 HTTP502·503·504·524이면 같은 jobId를 5·10·20·30초(이후30초) 간격으로 재조회한다. 화면에는 마지막 상태와 재시도 횟수를 표시한다. 완료 확인 후에만 다음 날짜를 전송한다. 업로드·분석 생성 POST를 재전송하지 않으며 인증/권한 오류·실제 FAILED는 중단한다. 기존 1시간 관찰 한도는 유지하며 한도 초과도 서버 작업 취소를 뜻하지 않는다.

변경 반영은 패널 실행 PC의 코드 갱신 후 프로세스 재시작으로 한다. EC2 재배포나 데이터 초기화는 필요 없다. 패널 프로세스를 재시작하면 날짜별 진행 기억은 초기화되므로 서버에서 완료된 날짜를 제외하고 남은 날짜만 선택한다.
