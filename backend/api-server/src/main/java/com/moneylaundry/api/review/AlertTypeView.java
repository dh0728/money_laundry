package com.moneylaundry.api.review;

import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * Alert 유형 모델 결과의 API 모양. 유형은 Alert 하나에 붙고, 모델이 준 6유형 확률을 그대로 보여 준다(확신 표시는 두지 않는다).
 *
 * <p>{code, probability, probabilities, status}: code는 가장 높은 유형, probability는 그 확률, probabilities는
 * 6유형 확률 전체(모델의 유형 순서), status는 JUDGED 판정 끝 · PENDING 재판정 대기 · RUNNING 재판정 중 · FAILED 재판정 실패(앞의 유형을
 * 그대로 보여 준다).
 */
public final class AlertTypeView {
  private AlertTypeView() {}

  /** 모델의 유형 순서. 룰 템플릿 이름과 같다. */
  public static final List<String> CODES =
      List.of("FAN_OUT", "FAN_IN", "CYCLE", "SCATTER_GATHER", "GATHER_SCATTER", "RANDOM");

  /** 화면과 AI 요약이 쓰는 유형 이름(프런트 api/codes.ts 와 같다). */
  public static final Map<String, String> LABELS =
      Map.of(
          "FAN_OUT", "분산 송금",
          "FAN_IN", "집중 수취",
          "CYCLE", "순환 거래",
          "SCATTER_GATHER", "뿌려서 모으기",
          "GATHER_SCATTER", "모아서 뿌리기",
          "RANDOM", "무작위 경로");

  /** 6유형 확률을 높은 순으로 "순환 거래 62.0%, 분산 송금 20.0%, …". 확률이 없으면 null. */
  public static String describe(Object probabilities) {
    if (probabilities == null) return null;
    var values = ReviewJson.object(probabilities);
    return CODES.stream()
        .filter(code -> values.get(code) instanceof Number)
        .sorted(
            Comparator.comparingDouble((String code) -> ((Number) values.get(code)).doubleValue())
                .reversed()
                .thenComparingInt(CODES::indexOf))
        .map(
            code ->
                LABELS.get(code)
                    + " "
                    + String.format(
                        java.util.Locale.ROOT,
                        "%.1f%%",
                        ((Number) values.get(code)).doubleValue() * 100))
        .collect(java.util.stream.Collectors.joining(", "));
  }

  /** review.alerts · review.cases 의 type_* 열에서. 판정한 적도 판정 중도 아니면 null. */
  public static Map<String, Object> of(Map<String, Object> row) {
    Object code = row.get("type_code"), status = row.get("type_status");
    if (code == null && (status == null || "JUDGED".equals(status))) return null;
    var out = new LinkedHashMap<String, Object>();
    out.put("code", code);
    out.put("probability", row.get("type_probability"));
    out.put("probabilities", ordered(row.get("type_probabilities")));
    out.put("status", status == null ? "JUDGED" : status);
    return out;
  }

  private static Map<String, Object> ordered(Object stored) {
    if (stored == null) return null;
    var values = ReviewJson.object(stored);
    var out = new LinkedHashMap<String, Object>();
    for (String code : CODES) out.put(code, values.get(code));
    return out;
  }

  /** Episode마다 묶인 Alert의 유형. ids가 null이면 모든 Episode. */
  public static Map<Long, List<Map<String, Object>>> forEpisodes(JdbcTemplate jdbc, Long[] ids) {
    var out = new HashMap<Long, List<Map<String, Object>>>();
    var rows =
        jdbc.queryForList(
            """
            select ea.episode_id,a.alert_id,a.type_code,a.type_probability,a.type_probabilities,a.type_status
            from review.episode_alerts ea join review.alerts a using(alert_id)
            """
                + (ids == null ? "" : " where ea.episode_id=any(?)")
                + " order by a.alert_id",
            ids == null ? new Object[0] : new Object[] {ids});
    for (var row : rows) {
      var item = new LinkedHashMap<String, Object>();
      item.put("alertId", row.get("alert_id"));
      item.put("type", of(row));
      out.computeIfAbsent(ReviewJson.number(row.get("episode_id")), key -> new ArrayList<>())
          .add(item);
    }
    return out;
  }
}
