package com.moneylaundry.api.rules.alertsetting;

import com.moneylaundry.api.review.ReviewJson;
import com.moneylaundry.api.rules.definition.RuleDefinition;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.stereotype.Component;

/**
 * Alert 생성 설정 카탈로그(resources/rules/alert-settings.json). 묶는 방식마다 화면에서 바꿀 수 있는 값 · 단위 · 허용 범위 · 기본값이
 * 들어 있고, 검증과 화면이 이 파일 하나를 본다.
 *
 * <p>화면과 API 는 사람이 읽는 단위(시간, %)를 쓰고 DB 에는 워커 정책의 필드 그대로 저장한다. 그 사이를 여기서 바꾼다.
 *
 * <ul>
 *   <li>INTEGER · DECIMAL: 그대로
 *   <li>HOURS: 시간 수 × 3,600,000,000 (마이크로초)
 *   <li>RATIO_PERCENT: 금액 비 하한 %. 약분한 분수 ratio_num / ratio_den 으로 저장한다(80 → 4 / 5)
 * </ul>
 */
@Component
public class AlertSettingCatalog {
  /** 1시간을 워커 정책의 단위(마이크로초)로. */
  static final long HOUR_US = 3_600_000_000L;

  /** 어느 값이 왜 안 되는가. field 는 값의 키이고, 묶는 방식 자체의 문제면 "method" 다. */
  public record Problem(String field, String message) {}

  /**
   * 검증한 설정.
   *
   * @param values 화면 단위의 값. 안 준 값은 기본값으로 채운다
   * @param stored DB 에 저장할 값(워커 정책의 필드와 단위). 키 순서가 고정돼 있다
   */
  public record Checked(
      String method,
      Map<String, Object> values,
      Map<String, Object> stored,
      List<Problem> problems) {
    public boolean ok() {
      return problems.isEmpty();
    }
  }

  private final Map<String, Object> root;
  private final Map<String, Map<String, Object>> methods = new LinkedHashMap<>();
  private final String defaultDigest;

  public AlertSettingCatalog() {
    this(read());
  }

  private AlertSettingCatalog(Map<String, Object> root) {
    this.root = root;
    for (var method : ReviewJson.rows(root.get("methods")))
      methods.put(method.get("key").toString(), method);
    String method = root.get("defaultMethod").toString();
    var defaults = check(method, Map.of());
    if (!defaults.ok())
      throw new IllegalStateException("rules/alert-settings.json 의 기본값이 허용 범위 밖입니다.");
    defaultDigest = digest(method, defaults.stored());
  }

  private static Map<String, Object> read() {
    try (var in = AlertSettingCatalog.class.getResourceAsStream("/rules/alert-settings.json")) {
      if (in == null) throw new IllegalStateException("rules/alert-settings.json 이 없습니다.");
      return ReviewJson.object(new String(in.readAllBytes(), StandardCharsets.UTF_8));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** GET /alert-settings 응답의 catalog. */
  public Map<String, Object> view() {
    return root;
  }

  /** 묶는 방식. 없는 키면 null. */
  public Map<String, Object> method(String key) {
    return key == null ? null : methods.get(key);
  }

  /** 값이 전부 기본값인 설정의 정책 이름. 워커에 고정돼 있던 정책의 이름과 같다. */
  public String defaultPolicyVersion() {
    return root.get("defaultPolicyVersion").toString();
  }

  /**
   * 이 설정으로 만든 Alert 의 근거에 남는 정책 이름. 값이 기본값과 같으면 기본 이름이고, 다르면 방식의 머리말에 지문 앞 12자를 붙인다. 값이 같으면 이름이 같고
   * 값이 하나라도 다르면 이름이 다르다.
   */
  public String policyVersion(Checked checked) {
    String digest = digest(checked.method(), checked.stored());
    return digest.equals(defaultDigest)
        ? defaultPolicyVersion()
        : method(checked.method()).get("versionPrefix") + "-" + digest.substring(0, 12);
  }

  private static String digest(String method, Map<String, Object> stored) {
    var body = new LinkedHashMap<String, Object>();
    body.put("method", method);
    body.put("params", new TreeMap<>(stored));
    return RuleDefinition.digest(body);
  }

  /** 받은 값을 범위와 값 사이의 규칙으로 검증하고 저장할 모양으로 바꾼다. 안 준 값은 기본값이다. */
  public Checked check(String methodKey, Map<String, Object> params) {
    var problems = new ArrayList<Problem>();
    var spec = method(methodKey);
    if (spec == null) {
      problems.add(new Problem("method", "묶는 방식을 골라야 합니다."));
      return new Checked(methodKey, Map.of(), Map.of(), problems);
    }
    if (!Boolean.TRUE.equals(spec.get("available")))
      problems.add(new Problem("method", "\"" + spec.get("label") + "\" 은 아직 고를 수 없습니다."));
    var given = params == null ? Map.<String, Object>of() : params;
    var fields = ReviewJson.rows(spec.get("fields"));
    var known = new HashSet<String>();
    for (var field : fields) known.add(field.get("key").toString());
    for (String key : given.keySet())
      if (!known.contains(key)) problems.add(new Problem(key, "\"" + key + "\" 은 바꿀 수 없는 값입니다."));
    var values = new LinkedHashMap<String, Object>();
    var stored = new TreeMap<String, Object>();
    for (var field : fields) {
      String key = field.get("key").toString();
      Object raw = given.containsKey(key) ? given.get(key) : field.get("default");
      String kind = field.get("kind").toString();
      BigDecimal value = number(raw);
      if (value == null) {
        problems.add(new Problem(key, field.get("label") + ": 숫자를 넣어야 합니다."));
        continue;
      }
      boolean whole = value.stripTrailingZeros().scale() <= 0;
      if ((!"DECIMAL".equals(kind) && !whole)
          || value.compareTo(number(field.get("min"))) < 0
          || value.compareTo(number(field.get("max"))) > 0) {
        problems.add(new Problem(key, field.get("label") + ": " + range(field, kind)));
        continue;
      }
      switch (kind) {
        case "DECIMAL" -> {
          values.put(key, value.doubleValue());
          stored.put(key, value.doubleValue());
        }
        case "HOURS" -> {
          values.put(key, value.longValueExact());
          stored.put(key, value.longValueExact() * HOUR_US);
        }
        case "RATIO_PERCENT" -> {
          long percent = value.longValueExact();
          long divisor = gcd(percent, 100);
          values.put(key, percent);
          stored.put("ratio_num", percent / divisor);
          stored.put("ratio_den", 100 / divisor);
        }
        default -> {
          values.put(key, value.longValueExact());
          stored.put(key, value.longValueExact());
        }
      }
    }
    // 값 사이의 규칙. 두 값이 모두 범위 안일 때만 본다.
    for (var rule : ReviewJson.rows(spec.get("rules"))) {
      BigDecimal left = number(values.get(rule.get("left")));
      BigDecimal right = number(values.get(rule.get("right")));
      if (left != null && right != null && left.compareTo(right) < 0)
        problems.add(new Problem(rule.get("left").toString(), rule.get("message").toString()));
    }
    return new Checked(methodKey, values, stored, problems);
  }

  /** 저장된 값을 화면 단위로. 저장한 뒤에 카탈로그에 생긴 값은 기본값으로 채운다. */
  public Map<String, Object> display(String methodKey, Map<String, Object> stored) {
    var values = new LinkedHashMap<String, Object>();
    var spec = method(methodKey);
    if (spec == null) return values;
    for (var field : ReviewJson.rows(spec.get("fields"))) {
      String key = field.get("key").toString();
      Object value = field.get("default");
      switch (field.get("kind").toString()) {
        case "DECIMAL" -> {
          if (stored.get(key) instanceof Number n) value = n.doubleValue();
        }
        case "HOURS" -> {
          if (stored.get(key) instanceof Number n) value = n.longValue() / HOUR_US;
        }
        case "RATIO_PERCENT" -> {
          if (stored.get("ratio_num") instanceof Number num
              && stored.get("ratio_den") instanceof Number den
              && den.longValue() > 0) value = num.longValue() * 100 / den.longValue();
        }
        default -> {
          if (stored.get(key) instanceof Number n) value = n.longValue();
        }
      }
      values.put(key, value);
    }
    return values;
  }

  private static String range(Map<String, Object> field, String kind) {
    return plain(field.get("min"))
        + " ~ "
        + plain(field.get("max"))
        + " "
        + field.get("unit")
        + ("DECIMAL".equals(kind) ? " 사이여야 합니다." : " 사이의 정수여야 합니다.");
  }

  private static String plain(Object value) {
    return number(value).stripTrailingZeros().toPlainString();
  }

  /** 숫자가 아니거나 유한하지 않으면 null. */
  private static BigDecimal number(Object value) {
    if (!(value instanceof Number n)) return null;
    try {
      return new BigDecimal(n.toString());
    } catch (NumberFormatException e) {
      return null;
    }
  }

  private static long gcd(long a, long b) {
    return b == 0 ? a : gcd(b, a % b);
  }
}
