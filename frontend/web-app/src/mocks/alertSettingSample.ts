import type { AlertSettingCatalog, AlertSettingView } from '@/api/alertSettings'

// 서버 없이 실행할 때(VITE_API_MODE 가 live 가 아닐 때) Alert 생성 설정 API 대신 답한다. @/api/alertSettings 가 부른다.
// 조회 하나만 답한다: 서버를 처음 띄웠을 때의 모습(기본 설정이 적용 중, 초안과 지난 설정 없음, 보는 사람은 관리자가 아님).
// 보기만 하는 샘플이라 검증 · 초안 저장 · 삭제 · 적용은 룰 샘플과 같은 문구로 거절한다.
// 카탈로그는 서버의 resources/rules/alert-settings.json 을 그대로 옮긴 것이다. 서버 쪽이 바뀌면 통째로 다시 옮긴다.

export { refuse } from './ruleSample'

const catalog = {
  "schema": 1, "defaultMethod": "ALGORITHM", "defaultPolicyVersion": "block-pin-3",
  "methods": [
    {"key": "ALGORITHM", "label": "Alert 생성 알고리즘", "available": true, "versionPrefix": "alg", "description": "씨앗 사이의 구조 관계(이어지는 금액 흐름, 부채꼴, 모았다 뿌림, 갈라졌다 모임)를 찾아 묶습니다. 관계를 못 찾은 씨앗은 Alert 가 되지 않습니다.",
      "groups": [
        {"key": "LIMIT", "label": "크기 · 기간 상한", "description": "Alert 하나가 커지는 것을 막습니다. 상한에 걸리면 합치지 않고 \"연결됨\" 기록만 남깁니다."},
        {"key": "FLOW", "label": "금액 흐름", "description": "받은 돈을 비슷한 금액으로 내보낸 두 거래를 잇는 조건입니다."},
        {"key": "STAR", "label": "부채꼴", "description": "한 계좌가 여러 상대에게 보내거나 여러 상대에게서 받은 씨앗을 묶는 조건입니다."},
        {"key": "RELAY", "label": "모았다 뿌림", "description": "같은 계좌에 모으기 부채꼴과 뿌리기 부채꼴이 함께 있을 때 둘을 잇는 조건입니다."},
        {"key": "HUB", "label": "허브 제외", "description": "거래가 아주 많은 계좌 하나 때문에 관계없는 씨앗이 한 Alert 가 되는 것을 막습니다."},
        {"key": "CONTEXT", "label": "참고 거래", "description": "Alert 계좌들의 주변 거래입니다. 화면에 보여 줄 뿐 묶는 결과에는 영향이 없습니다."}
      ],
      "fields": [
        {"key": "core_max", "group": "LIMIT", "label": "Alert 하나의 최대 거래 수", "kind": "INTEGER", "unit": "건", "min": 2, "max": 256, "step": 1, "default": 64, "description": "씨앗과 연결 거래를 더한 수입니다. 참고 거래는 세지 않습니다."},
        {"key": "span_max_us", "group": "LIMIT", "label": "Alert 하나의 최대 기간", "kind": "HOURS", "unit": "시간", "min": 24, "max": 720, "step": 1, "default": 336, "description": "첫 거래부터 마지막 거래까지의 기간입니다."},
        {"key": "hop_lag_us", "group": "FLOW", "label": "이어지는 두 거래의 최대 간격", "kind": "HOURS", "unit": "시간", "min": 1, "max": 720, "step": 1, "default": 168, "description": "받은 뒤 내보내기까지, 또는 경유 계좌의 두 단계 사이의 간격입니다."},
        {"key": "amount_ratio_percent", "group": "FLOW", "label": "금액 비 하한", "kind": "RATIO_PERCENT", "unit": "%", "min": 50, "max": 99, "step": 1, "default": 80, "stores": ["ratio_num", "ratio_den"], "description": "이어지는 두 거래의 금액 비가 이 값 이상이고 그 역수 이하일 때 잇습니다. 80 이면 0.8 ~ 1.25 입니다."},
        {"key": "star_gap_us", "group": "STAR", "label": "이웃한 두 거래의 최대 간격", "kind": "HOURS", "unit": "시간", "min": 1, "max": 720, "step": 1, "default": 96, "description": "같은 계좌 · 같은 방향의 씨앗을 시간순으로 놓고, 이웃한 두 거래가 이보다 벌어지면 끊습니다."},
        {"key": "star_width_us", "group": "STAR", "label": "부채꼴 하나의 최대 폭", "kind": "HOURS", "unit": "시간", "min": 1, "max": 720, "step": 1, "default": 192, "description": "부채꼴의 첫 거래부터 마지막 거래까지의 기간입니다. 이웃 간격보다 짧을 수 없습니다."},
        {"key": "star_min_counterparties", "group": "STAR", "label": "최소 상대 계좌 수", "kind": "INTEGER", "unit": "개", "min": 2, "max": 32, "step": 1, "default": 2, "description": "한 계좌 쌍 사이의 반복 거래는 부채꼴로 보지 않습니다."},
        {"key": "star_strong", "group": "STAR", "label": "강한 부채꼴의 최소 씨앗 수", "kind": "INTEGER", "unit": "건", "min": 2, "max": 32, "step": 1, "default": 5, "description": "이 수 이상이면 강한 부채꼴로 보고 먼저 묶습니다."},
        {"key": "relay_lead_us", "group": "RELAY", "label": "뿌리기가 앞설 수 있는 시간", "kind": "HOURS", "unit": "시간", "min": 0, "max": 168, "step": 1, "default": 6, "description": "뿌리기의 첫 거래가 모으기의 첫 거래보다 이만큼까지 먼저여도 잇습니다."},
        {"key": "relay_window_us", "group": "RELAY", "label": "모은 뒤 뿌리기까지의 최대 시간", "kind": "HOURS", "unit": "시간", "min": 1, "max": 720, "step": 1, "default": 120, "description": "모으기의 첫 거래 뒤 이 시간 안에 뿌리기가 시작돼야 합니다."},
        {"key": "hub_min_activity", "group": "HUB", "label": "허브로 보는 거래 수", "kind": "INTEGER", "unit": "건", "min": 2, "max": 1000000, "step": 1, "default": 512, "description": "아래 시간 안에 같은 방향 거래가 이 수 이상인 계좌가 대상입니다."},
        {"key": "hub_window_us", "group": "HUB", "label": "거래 수를 세는 시간", "kind": "HOURS", "unit": "시간", "min": 1, "max": 720, "step": 1, "default": 72, "description": "관계가 생긴 시점의 앞뒤로 이 시간 안의 거래를 셉니다."},
        {"key": "hub_max_seed_share_percent", "group": "HUB", "label": "씨앗 비중 상한", "kind": "INTEGER", "unit": "%", "min": 0, "max": 100, "step": 1, "default": 20, "description": "그 거래 가운데 씨앗이 이 비율 미만일 때만 허브로 보고 그 계좌로는 묶지 않습니다."},
        {"key": "context_score_min", "group": "CONTEXT", "label": "참고 거래의 최소 모델 점수", "kind": "DECIMAL", "unit": "점수", "min": 0, "max": 1, "step": 0.01, "default": 0.01, "description": "0 ~ 1 사이입니다. 이 점수 이상인 주변 거래만 붙입니다."},
        {"key": "context_max", "group": "CONTEXT", "label": "참고 거래 최대 건수", "kind": "INTEGER", "unit": "건", "min": 1, "max": 500, "step": 1, "default": 200, "description": "점수가 높은 순으로 이 건수까지 붙입니다."}
      ],
      "rules": [
        {"left": "star_width_us", "cmp": "GTE", "right": "star_gap_us", "message": "부채꼴 하나의 최대 폭은 이웃한 두 거래의 최대 간격보다 짧을 수 없습니다."},
        {"left": "span_max_us", "cmp": "GTE", "right": "hop_lag_us", "message": "Alert 하나의 최대 기간은 이어지는 두 거래의 최대 간격보다 짧을 수 없습니다."}
      ]},
    {"key": "SIMPLE_LINK", "label": "단순 계좌 연결", "available": true, "versionPrefix": "simple", "description": "씨앗끼리 송금 · 수취 계좌를 하나라도 공유하면 같은 Alert 로 묶습니다. 금액과 방향은 보지 않습니다. 연결 거래와 참고 거래는 붙지 않습니다.",
      "groups": [
        {"key": "LINK", "label": "연결", "description": "같은 계좌에서 시간순으로 이웃한 두 씨앗을 잇는 조건입니다."},
        {"key": "LIMIT", "label": "크기 · 기간 상한", "description": "Alert 하나가 커지는 것을 막습니다. 상한에 걸리면 합치지 않고 \"연결됨\" 기록만 남깁니다."},
        {"key": "HUB", "label": "허브 제외", "description": "거래가 아주 많은 계좌로는 묶지 않습니다."}
      ],
      "fields": [
        {"key": "link_gap_us", "group": "LINK", "label": "이웃한 두 씨앗의 최대 간격", "kind": "HOURS", "unit": "시간", "min": 24, "max": 336, "step": 1, "default": 168, "choices": [24, 96, 168, 336], "description": "같은 계좌에서 시간순으로 이웃한 두 씨앗이 이 시간 안이면 잇습니다."},
        {"key": "core_max", "group": "LIMIT", "label": "Alert 하나의 최대 거래 수", "kind": "INTEGER", "unit": "건", "min": 2, "max": 256, "step": 1, "default": 64, "description": "씨앗 수입니다."},
        {"key": "span_max_us", "group": "LIMIT", "label": "Alert 하나의 최대 기간", "kind": "HOURS", "unit": "시간", "min": 24, "max": 720, "step": 1, "default": 336, "description": "첫 거래부터 마지막 거래까지의 기간입니다."},
        {"key": "hub_min_activity", "group": "HUB", "label": "허브로 보는 거래 수", "kind": "INTEGER", "unit": "건", "min": 0, "max": 1000000, "step": 1, "default": 512, "description": "아래 시간 안에 거래가 이 수 이상인 계좌로는 잇지 않습니다. 0 이면 허브를 두지 않습니다."},
        {"key": "hub_window_us", "group": "HUB", "label": "거래 수를 세는 시간", "kind": "HOURS", "unit": "시간", "min": 1, "max": 720, "step": 1, "default": 72, "description": "잇는 시점의 앞뒤로 이 시간 안의 거래를 셉니다."}
      ],
      "rules": [
        {"left": "span_max_us", "cmp": "GTE", "right": "link_gap_us", "message": "Alert 하나의 최대 기간은 이웃한 두 씨앗의 최대 간격보다 짧을 수 없습니다."}
      ]}
  ]
} as unknown as AlertSettingCatalog

/** 적용 중인 기본 설정의 값. 카탈로그 ALGORITHM 의 기본값과 같다(화면 단위: 시간 수, %). */
const defaults: Record<string, number> = {"core_max": 64, "span_max_us": 336, "hop_lag_us": 168, "amount_ratio_percent": 80, "star_gap_us": 96, "star_width_us": 192, "star_min_counterparties": 2, "star_strong": 5, "relay_lead_us": 6, "relay_window_us": 120, "hub_min_activity": 512, "hub_window_us": 72, "hub_max_seed_share_percent": 20, "context_score_min": 0.01, "context_max": 200}

const sampleView: AlertSettingView = {
  catalog,
  active: {
    settingId: 1, method: 'ALGORITHM', methodLabel: 'Alert 생성 알고리즘', params: defaults,
    policyVersion: 'block-pin-3', isDefault: true, status: 'ACTIVE',
    author: null, savedAt: '2023-09-17T00:00:00Z', comment: null, appliedBy: null, appliedAt: '2023-09-17T00:00:00Z', retiredAt: null,
  },
  draft: null,
  history: [],
  canApply: false,
}

/** 응답을 고쳐 써도 샘플이 바뀌지 않게 복사해서 준다. */
export const view = async (): Promise<AlertSettingView> => structuredClone(sampleView)
