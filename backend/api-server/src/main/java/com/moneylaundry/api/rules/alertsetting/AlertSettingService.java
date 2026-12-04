package com.moneylaundry.api.rules.alertsetting;

import com.moneylaundry.api.common.ApiException;
import com.moneylaundry.api.common.BusinessTime;
import com.moneylaundry.api.review.ReviewJson;
import java.sql.Timestamp;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Alert 생성 설정: 씨앗을 Alert 로 묶는 방식과 그 값을 조회 · 검증하고, 초안으로 저장한 뒤 적용한다(rules.alert_settings).
 *
 * <pre>
 * DRAFT ─적용→ ACTIVE ─다음 설정을 적용→ RETIRED
 * </pre>
 *
 * 초안은 한 번에 하나이고 저장할 때마다 그 줄을 고쳐 쓴다. 적용 중인 설정과 지난 설정은 고치지 않는다. 초안 저장 · 삭제 · 적용은 관리자만 하고, 적용할 때는 사유를
 * 꼭 적는다.
 */
@Service
public class AlertSettingService {
  /** 검증 · 초안 저장 요청. params 는 화면 단위의 값이고 안 준 값은 기본값이다. */
  public record Input(String method, Map<String, Object> params) {}

  /** 초안 적용 요청. policyVersion 은 화면이 보고 있던 초안의 정책 이름이다. 그 사이 초안이 바뀌었으면 적용하지 않는다. */
  public record ApplyInput(String policyVersion, String comment) {}

  /** 사유의 길이. 룰 상태 명령의 사유와 같은 값이다. */
  private static final int COMMENT_LIMIT = 2000;

  /** 화면에 보여 주는 지난 설정의 수. */
  private static final int HISTORY_LIMIT = 50;

  private static final String ROWS =
      """
      select s.setting_id,s.method,s.params,s.policy_version,s.status,s.comment,
             s.saved_at,s.applied_at,s.retired_at,a.name as author,u.name as applied_by
      from rules.alert_settings s
      left join core.users a on a.user_id=s.author_id
      left join core.users u on u.user_id=s.applied_by
      """;

  private final JdbcTemplate jdbc;
  private final TransactionTemplate tx;
  private final BusinessTime time;
  private final AlertSettingCatalog catalog;

  public AlertSettingService(
      JdbcTemplate jdbc, TransactionTemplate tx, BusinessTime time, AlertSettingCatalog catalog) {
    this.jdbc = jdbc;
    this.tx = tx;
    this.time = time;
    this.catalog = catalog;
  }

  private static ApiException invalid(String detail) {
    return new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", detail);
  }

  private static void adminOnly(boolean admin) {
    if (!admin)
      throw new ApiException(
          HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", "관리자만 Alert 생성 설정을 바꿀 수 있습니다.");
  }

  // ---- 조회 ----

  /** 카탈로그, 적용 중인 설정, 초안(없으면 null), 지난 설정(최근 것부터). */
  public Map<String, Object> view(boolean admin) {
    var active = row(jdbc.queryForMap(ROWS + " where s.status='ACTIVE'"));
    Map<String, Object> draft = null;
    for (var line : jdbc.queryForList(ROWS + " where s.status='DRAFT'")) {
      draft = row(line);
      // 적용 중인 설정과 값이 같은 초안은 적용할 수 없다
      draft.put("sameAsActive", active.get("policyVersion").equals(draft.get("policyVersion")));
    }
    var history = new ArrayList<Map<String, Object>>();
    for (var line :
        jdbc.queryForList(
            ROWS + " where s.status='RETIRED' order by s.retired_at desc,s.setting_id desc limit ?",
            HISTORY_LIMIT)) history.add(row(line));
    var out = new LinkedHashMap<String, Object>();
    out.put("catalog", catalog.view());
    out.put("active", active);
    out.put("draft", draft);
    out.put("history", history);
    out.put("canApply", admin);
    return out;
  }

  private Map<String, Object> row(Map<String, Object> line) {
    String method = line.get("method").toString();
    var spec = catalog.method(method);
    var out = new LinkedHashMap<String, Object>();
    out.put("settingId", line.get("setting_id"));
    out.put("method", method);
    out.put("methodLabel", spec == null ? method : spec.get("label"));
    out.put("params", catalog.display(method, ReviewJson.object(line.get("params"))));
    out.put("policyVersion", line.get("policy_version"));
    out.put("isDefault", catalog.defaultPolicyVersion().equals(line.get("policy_version")));
    out.put("status", line.get("status"));
    // 처음부터 있는 기본값 줄은 저장한 사람도 적용한 사람도 없다
    out.put("author", line.get("author"));
    out.put("savedAt", text(line.get("saved_at")));
    out.put("comment", line.get("comment"));
    out.put("appliedBy", line.get("applied_by"));
    out.put("appliedAt", text(line.get("applied_at")));
    out.put("retiredAt", text(line.get("retired_at")));
    return out;
  }

  private static String text(Object timestamp) {
    return timestamp == null ? null : ((Timestamp) timestamp).toInstant().toString();
  }

  // ---- 검증 ----

  /** 저장 없이 검증한다. 저장하면 붙을 정책 이름과, 적용 중인 설정과 같은지를 같이 준다. */
  public Map<String, Object> validate(Input in) {
    var checked = check(in);
    var problems = new ArrayList<Map<String, Object>>();
    for (var problem : checked.problems()) {
      var line = new LinkedHashMap<String, Object>();
      line.put("field", problem.field());
      line.put("message", problem.message());
      problems.add(line);
    }
    String version = checked.ok() ? catalog.policyVersion(checked) : null;
    var out = new LinkedHashMap<String, Object>();
    out.put("ok", checked.ok());
    out.put("problems", problems);
    out.put("params", checked.values());
    out.put("policyVersion", version);
    out.put("isDefault", version == null ? null : version.equals(catalog.defaultPolicyVersion()));
    out.put("sameAsActive", version == null ? null : version.equals(activeVersion()));
    return out;
  }

  private AlertSettingCatalog.Checked check(Input in) {
    if (in == null) throw invalid("묶는 방식을 골라야 합니다.");
    return catalog.check(in.method(), in.params());
  }

  private String activeVersion() {
    return jdbc.queryForObject(
        "select policy_version from rules.alert_settings where status='ACTIVE'", String.class);
  }

  // ---- 초안 ----

  /** 초안을 저장한다. 초안이 없으면 만들고 있으면 그 줄을 고쳐 쓴다. 검증을 통과한 값만 저장한다. 적용 중인 설정은 그대로다. */
  public Map<String, Object> saveDraft(long user, boolean admin, Input in) {
    adminOnly(admin);
    var checked = check(in);
    if (!checked.ok()) throw invalid(checked.problems().getFirst().message());
    // 초안은 한 줄뿐이라(alert_settings_current) 있으면 고쳐 쓴다
    jdbc.update(
        """
        insert into rules.alert_settings(method,params,policy_version,status,author_id,saved_at)
        values(?,?::jsonb,?,'DRAFT',?,?)
        on conflict (status) where status in ('ACTIVE','DRAFT') do update
        set method=excluded.method,params=excluded.params,policy_version=excluded.policy_version,
            author_id=excluded.author_id,saved_at=excluded.saved_at
        """,
        checked.method(),
        ReviewJson.encode(checked.stored()),
        catalog.policyVersion(checked),
        user,
        Timestamp.from(time.now()));
    return view(true);
  }

  /** 초안을 버린다. 적용 중인 설정과 지난 설정은 지우지 않는다. */
  public void deleteDraft(boolean admin) {
    adminOnly(admin);
    if (jdbc.update("delete from rules.alert_settings where status='DRAFT'") == 0)
      throw ApiException.notFound("초안이 없습니다.");
  }

  /**
   * 초안을 적용한다. 다음 분석부터 이 설정으로 Alert 를 만든다. 적용 중이던 설정은 RETIRED 가 된다. 적용 중인 설정과 값이 같으면 바꿀 것이 없으므로 거절한다
   * (지난 설정과 같은 값은 다시 적용할 수 있고 그때는 그 설정과 같은 정책 이름이 된다).
   */
  public Map<String, Object> applyDraft(long user, boolean admin, ApplyInput in) {
    adminOnly(admin);
    String comment = in == null || in.comment() == null ? "" : in.comment().strip();
    if (comment.isEmpty()) throw invalid("적용하는 사유를 적어야 합니다.");
    if (comment.length() > COMMENT_LIMIT) throw invalid("사유는 " + COMMENT_LIMIT + "자 이하여야 합니다.");
    return tx.execute(
        s -> {
          var drafts =
              jdbc.queryForList(
                  """
                  select setting_id,method,params,policy_version from rules.alert_settings
                  where status='DRAFT' for update
                  """);
          if (drafts.isEmpty()) throw ApiException.invalidTransition("적용할 초안이 없습니다.");
          var draft = drafts.getFirst();
          String version = draft.get("policy_version").toString();
          if (!version.equals(in.policyVersion()))
            throw ApiException.invalidTransition("초안이 바뀌었습니다. 다시 확인하세요.");
          // 저장한 뒤 카탈로그의 범위나 기본값이 바뀌었으면 다시 저장하게 한다
          String method = draft.get("method").toString();
          var checked =
              catalog.check(
                  method, catalog.display(method, ReviewJson.object(draft.get("params"))));
          if (!checked.ok() || !version.equals(catalog.policyVersion(checked)))
            throw ApiException.invalidTransition("초안의 값이 지금 허용 범위와 맞지 않습니다. 다시 저장하세요.");
          // 적용 중인 줄을 잠근다. 동시에 온 두 요청 가운데 뒤의 것은 초안을 못 찾아 위에서 끝난다.
          var active =
              jdbc.queryForMap(
                  """
                  select setting_id,policy_version from rules.alert_settings
                  where status='ACTIVE' for update
                  """);
          if (version.equals(active.get("policy_version")))
            throw ApiException.invalidTransition("지금 적용 중인 설정과 값이 같습니다.");
          Timestamp at = Timestamp.from(time.now());
          jdbc.update(
              "update rules.alert_settings set status='RETIRED',retired_at=? where setting_id=?",
              at,
              active.get("setting_id"));
          jdbc.update(
              """
              update rules.alert_settings set status='ACTIVE',comment=?,applied_by=?,applied_at=?
              where setting_id=?
              """,
              comment,
              user,
              at,
              draft.get("setting_id"));
          return view(true);
        });
  }
}
