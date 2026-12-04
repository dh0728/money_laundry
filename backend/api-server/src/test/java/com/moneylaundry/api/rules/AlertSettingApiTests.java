package com.moneylaundry.api.rules;

import static com.moneylaundry.api.review.ReviewJson.*;
import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.moneylaundry.api.TestcontainersConfiguration;
import com.moneylaundry.api.analysis.AnalysisScheduler;
import com.moneylaundry.api.rules.alertsetting.AlertSettingCatalog;
import com.moneylaundry.api.rules.engine.AlertInputStep;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/** Alert 생성 설정의 조회 · 검증 · 초안 저장 · 삭제 · 적용을 실제 로그인 세션과 HTTP 경로로 확인하고, 분석에 설정이 고정되는 것을 확인한다. */
@SpringBootTest(properties = {"spring.profiles.active=local"})
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AlertSettingApiTests {
  static final String URL = "/api/v1/alert-settings";

  @Autowired MockMvc mvc;
  @Autowired JdbcTemplate jdbc;
  @Autowired PasswordEncoder encoder;
  @Autowired AlertSettingCatalog catalog;
  @Autowired AlertInputStep inputStep;
  @MockitoBean AnalysisScheduler scheduler;
  MockHttpSession session;
  String token;

  /** 사람이 만든 설정(초안 포함)을 지우고 처음부터 있는 기본값 줄만 ACTIVE 로 남긴다. */
  @BeforeEach
  @AfterEach
  void reset() {
    // 설정을 고정한 분석(run)이 설정 줄을 가리키므로 먼저 비운다
    jdbc.execute("truncate analysis.jobs cascade");
    jdbc.update("delete from rules.alert_settings where author_id is not null");
    jdbc.update(
        "update rules.alert_settings set status='ACTIVE',retired_at=null where author_id is null");
    jdbc.update(
        "update core.users set password_hash=? where username in ('l1a','l1b','admin')",
        encoder.encode("Test-password-123"));
  }

  void login(String username) throws Exception {
    session = new MockHttpSession();
    csrf();
    mvc.perform(
            post("/api/auth/login")
                .session(session)
                .header("X-CSRF-TOKEN", token)
                .param("username", username)
                .param("password", "Test-password-123"))
        .andExpect(status().isOk());
    csrf();
  }

  void csrf() throws Exception {
    token =
        object(
                mvc.perform(get("/api/auth/csrf").session(session))
                    .andReturn()
                    .getResponse()
                    .getContentAsString())
            .get("token")
            .toString();
  }

  ResultActions send(MockHttpServletRequestBuilder request, Object body) throws Exception {
    return mvc.perform(
        request
            .session(session)
            .header("X-CSRF-TOKEN", token)
            .contentType(MediaType.APPLICATION_JSON)
            .content(encode(body)));
  }

  static Map<String, Object> input(Map<String, Object> params) {
    var body = new LinkedHashMap<String, Object>();
    body.put("method", "ALGORITHM");
    body.put("params", params);
    return body;
  }

  static Map<String, Object> apply(String policyVersion, String comment) {
    var body = new LinkedHashMap<String, Object>();
    body.put("policyVersion", policyVersion);
    if (comment != null) body.put("comment", comment);
    return body;
  }

  Map<String, Object> json(ResultActions result) throws Exception {
    return object(result.andReturn().getResponse().getContentAsString());
  }

  /** 상태별 줄 수. "적용 중/초안/전체". */
  String counts() {
    return jdbc.queryForObject(
        """
        select concat_ws('/',count(*) filter (where status='ACTIVE'),
          count(*) filter (where status='DRAFT'),count(*))
        from rules.alert_settings
        """,
        String.class);
  }

  /** 분석 한 번. seq 는 입력 순번이고 분석마다 달라야 한다. */
  UUID analysis(long seq) {
    UUID run = UUID.randomUUID();
    long job =
        jdbc.queryForObject(
            """
            insert into analysis.jobs
              (status,analysis_date,threshold_value,current_stage,analysis_cutoff_at,business_at)
            values('COMPLETED',date '2099-01-01' + ?,.7,'COMPLETE',now(),now()) returning job_id
            """,
            Long.class,
            (int) seq);
    jdbc.update(
        """
        insert into analysis.runs(run_id,job_id,input_revision,status,input_seq)
        values(?,?,1,'ACTIVE',?)
        """,
        run,
        job,
        seq);
    return run;
  }

  /** 그 분석에 고정된 설정. "정책 이름/묶는 방식/최대 거래 수". 고정되지 않았으면 빈 문자열. */
  String pinned(UUID run) {
    return jdbc.queryForObject(
        """
        select concat_ws('/',alert_policy->>'policyVersion',alert_policy->>'method',
          alert_policy->'params'->>'core_max')
        from analysis.runs where run_id=?
        """,
        String.class,
        run);
  }

  @Test
  void the_active_setting_is_pinned_to_an_analysis_once() throws Exception {
    UUID first = analysis(1);
    assertThat(pinned(first)).isEmpty();
    inputStep.freeze(first);
    assertThat(pinned(first)).isEqualTo("block-pin-3/ALGORITHM/64");
    // 워커가 읽는 사본의 값은 설정 줄의 값과 같다
    assertThat(
            jdbc.queryForObject(
                """
                select r.alert_policy->'params'=s.params from analysis.runs r
                join rules.alert_settings s on s.setting_id=r.alert_setting_id where r.run_id=?
                """,
                Boolean.class,
                first))
        .isTrue();

    login("admin");
    var saved = json(send(put(URL + "/draft"), input(Map.of("core_max", 32))));
    String version = object(saved.get("draft")).get("policyVersion").toString();
    // 초안은 고정되지 않는다. 적용 중인 설정만 고정된다.
    UUID second = analysis(2);
    inputStep.freeze(second);
    assertThat(pinned(second)).isEqualTo("block-pin-3/ALGORITHM/64");
    send(post(URL + "/draft/apply"), apply(version, "묶음을 작게")).andExpect(status().isOk());

    // 이미 고정한 분석은 단계가 다시 돌아도, 그 사이 설정이 바뀌어도 그대로다
    inputStep.freeze(first);
    inputStep.freeze(second);
    assertThat(pinned(first)).isEqualTo("block-pin-3/ALGORITHM/64");
    assertThat(pinned(second)).isEqualTo("block-pin-3/ALGORITHM/64");
    // 새 설정은 적용한 뒤 ALERTS 단계에 들어가는 분석부터 쓰인다
    UUID third = analysis(3);
    inputStep.freeze(third);
    assertThat(pinned(third)).isEqualTo(version + "/ALGORITHM/32");
  }

  static Map<String, Object> simple(Map<String, Object> params) {
    var body = new LinkedHashMap<String, Object>();
    body.put("method", "SIMPLE_LINK");
    body.put("params", params);
    return body;
  }

  @Test
  void simple_account_linking_is_saved_applied_and_pinned_like_the_algorithm() throws Exception {
    login("admin");
    // 방식마다 바꿀 수 있는 값이 다르다. 값 사이의 규칙도 방식의 것을 본다.
    send(post(URL + "/validate"), simple(Map.of("hop_lag_us", 24)))
        .andExpect(jsonPath("$.ok").value(false))
        .andExpect(jsonPath("$.problems[0].field").value("hop_lag_us"));
    send(post(URL + "/validate"), simple(Map.of("link_gap_us", 48, "span_max_us", 24)))
        .andExpect(jsonPath("$.ok").value(false))
        .andExpect(jsonPath("$.problems[0].field").value("span_max_us"));
    send(put(URL + "/draft"), simple(Map.of("link_gap_us", 48, "span_max_us", 24)))
        .andExpect(status().isBadRequest());
    // 값을 안 바꿔도 묶는 방식이 다르면 기본 설정이 아니다
    var plain = json(send(post(URL + "/validate"), simple(Map.of())));
    assertThat(plain.get("ok")).isEqualTo(true);
    assertThat(plain.get("policyVersion").toString()).matches("simple-[0-9a-f]{12}");
    assertThat(plain.get("isDefault")).isEqualTo(false);
    assertThat(plain.get("sameAsActive")).isEqualTo(false);

    var saved =
        json(send(put(URL + "/draft"), simple(Map.of("link_gap_us", 96, "hub_min_activity", 0))));
    var draft = object(saved.get("draft"));
    String version = draft.get("policyVersion").toString();
    assertThat(version).matches("simple-[0-9a-f]{12}").isNotEqualTo(plain.get("policyVersion"));
    assertThat(draft).containsEntry("method", "SIMPLE_LINK").containsEntry("isDefault", false);
    assertThat(object(draft.get("params")))
        .containsOnlyKeys(
            "link_gap_us", "core_max", "span_max_us", "hub_min_activity", "hub_window_us")
        .containsEntry("link_gap_us", 96)
        .containsEntry("core_max", 64)
        .containsEntry("hub_min_activity", 0);
    send(post(URL + "/draft/apply"), apply(version, "단순 연결로 바꿔 본다"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.active.method").value("SIMPLE_LINK"))
        .andExpect(jsonPath("$.active.policyVersion").value(version));
    // 시간은 마이크로초로 저장한다
    assertThat(
            jdbc.queryForObject(
                """
                select concat_ws('/',method,params->>'link_gap_us',params->>'hub_min_activity')
                from rules.alert_settings where status='ACTIVE'
                """,
                String.class))
        .isEqualTo("SIMPLE_LINK/345600000000/0");

    UUID run = analysis(1);
    inputStep.freeze(run);
    assertThat(pinned(run)).isEqualTo(version + "/SIMPLE_LINK/64");
  }

  @Test
  void the_seeded_default_matches_the_catalog_defaults() {
    // V4 가 넣은 기본값 줄과 카탈로그 기본값을 저장 모양으로 바꾼 것이 같아야 한다. 다르면 기본값이 기본 정책 이름을 잃는다.
    var defaults = catalog.check("ALGORITHM", Map.of());
    assertThat(defaults.ok()).isTrue();
    assertThat(catalog.policyVersion(defaults)).isEqualTo("block-pin-3");
    assertThat(
            jdbc.queryForObject(
                "select params=?::jsonb from rules.alert_settings where author_id is null",
                Boolean.class,
                encode(defaults.stored())))
        .isTrue();
  }

  @Test
  void everyone_reads_the_setting_and_only_admin_changes_it() throws Exception {
    login("l1a");
    mvc.perform(get(URL).session(session))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.catalog.methods[0].key").value("ALGORITHM"))
        .andExpect(jsonPath("$.active.method").value("ALGORITHM"))
        .andExpect(jsonPath("$.active.status").value("ACTIVE"))
        .andExpect(jsonPath("$.active.policyVersion").value("block-pin-3"))
        .andExpect(jsonPath("$.active.isDefault").value(true))
        .andExpect(jsonPath("$.active.appliedBy").doesNotExist())
        // 화면 단위: 시간은 시간 수, 금액 비는 %
        .andExpect(jsonPath("$.active.params.core_max").value(64))
        .andExpect(jsonPath("$.active.params.span_max_us").value(336))
        .andExpect(jsonPath("$.active.params.amount_ratio_percent").value(80))
        .andExpect(jsonPath("$.active.params.context_score_min").value(0.01))
        .andExpect(jsonPath("$.draft").doesNotExist())
        .andExpect(jsonPath("$.history.length()").value(0))
        .andExpect(jsonPath("$.canApply").value(false));
    send(put(URL + "/draft"), input(Map.of("core_max", 32))).andExpect(status().isForbidden());
    send(post(URL + "/draft/apply"), apply("block-pin-3", "적용")).andExpect(status().isForbidden());
    send(delete(URL + "/draft"), Map.of()).andExpect(status().isForbidden());
    assertThat(counts()).isEqualTo("1/0/1");
  }

  @Test
  void validate_reports_problems_and_the_policy_name_without_saving() throws Exception {
    login("l1a");
    for (var invalid :
        List.of(
            Map.<String, Object>of("core_max", 1), // 범위 밖
            Map.<String, Object>of("core_max", 64.5), // 정수가 아님
            Map.<String, Object>of("core_max", "64"), // 숫자가 아님
            Map.<String, Object>of("context_score_min", 1.5),
            Map.<String, Object>of("walk_scan", 10))) // 바꿀 수 없는 값
    send(post(URL + "/validate"), input(invalid))
          .andExpect(status().isOk())
          .andExpect(jsonPath("$.ok").value(false))
          .andExpect(jsonPath("$.problems[0].field").value(invalid.keySet().iterator().next()))
          .andExpect(jsonPath("$.policyVersion").doesNotExist());
    // 값 사이의 규칙: 부채꼴의 폭은 이웃 간격보다 짧을 수 없다
    send(post(URL + "/validate"), input(Map.of("star_gap_us", 200, "star_width_us", 100)))
        .andExpect(jsonPath("$.ok").value(false))
        .andExpect(jsonPath("$.problems[0].field").value("star_width_us"));
    // 없는 방식
    send(post(URL + "/validate"), Map.of("method", "NONE"))
        .andExpect(jsonPath("$.ok").value(false))
        .andExpect(jsonPath("$.problems[0].field").value("method"));

    // 안 준 값은 기본값이다. 전부 기본값이면 기본 정책 이름이고 적용 중인 설정과 같다.
    send(post(URL + "/validate"), input(Map.of()))
        .andExpect(jsonPath("$.ok").value(true))
        .andExpect(jsonPath("$.params.core_max").value(64))
        .andExpect(jsonPath("$.policyVersion").value("block-pin-3"))
        .andExpect(jsonPath("$.isDefault").value(true))
        .andExpect(jsonPath("$.sameAsActive").value(true));
    var changed = json(send(post(URL + "/validate"), input(Map.of("core_max", 32))));
    assertThat(changed.get("ok")).isEqualTo(true);
    assertThat(changed.get("policyVersion").toString()).matches("alg-[0-9a-f]{12}");
    assertThat(changed.get("isDefault")).isEqualTo(false);
    assertThat(changed.get("sameAsActive")).isEqualTo(false);
    assertThat(counts()).isEqualTo("1/0/1");
  }

  @Test
  void admin_saves_one_draft_rewrites_it_and_discards_it() throws Exception {
    login("admin");
    send(put(URL + "/draft"), input(Map.of("core_max", 1))).andExpect(status().isBadRequest());
    send(put(URL + "/draft"), Map.of("method", "NONE")).andExpect(status().isBadRequest());
    assertThat(counts()).isEqualTo("1/0/1");

    var saved = json(send(put(URL + "/draft"), input(Map.of("core_max", 32))));
    var draft = object(saved.get("draft"));
    assertThat(draft.get("status")).isEqualTo("DRAFT");
    assertThat(draft.get("policyVersion").toString()).matches("alg-[0-9a-f]{12}");
    assertThat(draft.get("sameAsActive")).isEqualTo(false);
    assertThat(draft.get("appliedAt")).isNull();
    assertThat(draft.get("author"))
        .isEqualTo(
            jdbc.queryForObject(
                "select name from core.users where username='admin'", String.class));
    // 안 준 값은 기본값으로 채워 저장한다
    assertThat(object(draft.get("params")))
        .containsEntry("core_max", 32)
        .containsEntry("span_max_us", 336);
    // 초안을 저장해도 적용 중인 설정은 그대로다
    assertThat(object(saved.get("active"))).containsEntry("policyVersion", "block-pin-3");
    assertThat(counts()).isEqualTo("1/1/2");

    // 다시 저장하면 같은 줄을 고쳐 쓴다
    var again = json(send(put(URL + "/draft"), input(Map.of("core_max", 48))));
    assertThat(object(again.get("draft")))
        .containsEntry("settingId", draft.get("settingId"))
        .doesNotContainEntry("policyVersion", draft.get("policyVersion"));
    assertThat(object(object(again.get("draft")).get("params"))).containsEntry("core_max", 48);
    assertThat(counts()).isEqualTo("1/1/2");

    // 적용 중인 설정과 같은 값도 초안으로는 저장된다. 적용은 안 된다.
    send(put(URL + "/draft"), input(Map.of()))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.draft.policyVersion").value("block-pin-3"))
        .andExpect(jsonPath("$.draft.sameAsActive").value(true));
    send(post(URL + "/draft/apply"), apply("block-pin-3", "같은 값")).andExpect(status().isConflict());

    send(delete(URL + "/draft"), Map.of()).andExpect(status().isNoContent());
    send(delete(URL + "/draft"), Map.of()).andExpect(status().isNotFound());
    mvc.perform(get(URL).session(session)).andExpect(jsonPath("$.draft").doesNotExist());
    assertThat(counts()).isEqualTo("1/0/1");
  }

  @Test
  void admin_applies_the_draft_and_earlier_settings_stay_as_history() throws Exception {
    login("admin");
    var params = Map.<String, Object>of("core_max", 32, "amount_ratio_percent", 90);
    String reason = "묶음을 작게, 금액은 더 엄격하게";
    // 초안이 없으면 적용할 것이 없다
    send(post(URL + "/draft/apply"), apply("block-pin-3", reason)).andExpect(status().isConflict());

    var saved = json(send(put(URL + "/draft"), input(params)).andExpect(status().isOk()));
    String version = object(saved.get("draft")).get("policyVersion").toString();
    send(post(URL + "/draft/apply"), apply(version, null)).andExpect(status().isBadRequest());
    send(post(URL + "/draft/apply"), apply(version, "  ")).andExpect(status().isBadRequest());
    // 화면이 보던 초안과 저장된 초안이 다르면 적용하지 않는다
    send(post(URL + "/draft/apply"), apply("alg-000000000000", reason))
        .andExpect(status().isConflict());
    send(post(URL + "/draft/apply"), apply(null, reason)).andExpect(status().isConflict());
    assertThat(counts()).isEqualTo("1/1/2");

    var applied = json(send(post(URL + "/draft/apply"), apply(version, reason)));
    var active = object(applied.get("active"));
    assertThat(active)
        .containsEntry("settingId", object(saved.get("draft")).get("settingId"))
        .containsEntry("status", "ACTIVE")
        .containsEntry("policyVersion", version)
        .containsEntry("isDefault", false)
        .containsEntry("comment", reason)
        .containsEntry("appliedBy", active.get("author"));
    assertThat(active.get("appliedAt")).isNotNull();
    assertThat(applied.get("draft")).isNull();
    assertThat(rows(applied.get("history"))).hasSize(1);
    assertThat(rows(applied.get("history")).getFirst())
        .containsEntry("policyVersion", "block-pin-3")
        .containsEntry("status", "RETIRED");
    // DB 에는 워커 정책의 필드와 단위로 들어간다: 시간은 마이크로초, 금액 비는 약분한 분수
    assertThat(
            jdbc.queryForObject(
                """
                select concat_ws('/',params->>'core_max',params->>'ratio_num',params->>'ratio_den',
                  params->>'span_max_us')
                from rules.alert_settings where status='ACTIVE'
                """,
                String.class))
        .isEqualTo("32/9/10/1209600000000");
    assertThat(counts()).isEqualTo("1/0/2");

    // 기본값으로 되돌리면 기본 정책 이름으로 돌아간다
    send(put(URL + "/draft"), input(Map.of())).andExpect(status().isOk());
    send(post(URL + "/draft/apply"), apply("block-pin-3", "기본값으로"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.active.policyVersion").value("block-pin-3"))
        .andExpect(jsonPath("$.active.isDefault").value(true))
        .andExpect(jsonPath("$.history.length()").value(2))
        .andExpect(jsonPath("$.history[0].policyVersion").value(version));
    // 지난 설정과 같은 값을 다시 적용하면 정책 이름도 같다
    send(put(URL + "/draft"), input(params))
        .andExpect(jsonPath("$.draft.policyVersion").value(version));
    send(post(URL + "/draft/apply"), apply(version, "다시 작게"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.active.policyVersion").value(version));
    assertThat(counts()).isEqualTo("1/0/4");

    login("l1a");
    mvc.perform(get(URL).session(session))
        .andExpect(jsonPath("$.active.policyVersion").value(version))
        .andExpect(jsonPath("$.canApply").value(false));
  }
}
