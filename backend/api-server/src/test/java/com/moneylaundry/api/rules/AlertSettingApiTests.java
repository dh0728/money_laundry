package com.moneylaundry.api.rules;

import static com.moneylaundry.api.review.ReviewJson.*;
import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.moneylaundry.api.TestcontainersConfiguration;
import com.moneylaundry.api.analysis.AnalysisScheduler;
import com.moneylaundry.api.rules.alertsetting.AlertSettingCatalog;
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

/** Alert 생성 설정의 조회 · 검증 · 초안 저장 · 삭제 · 적용을 실제 로그인 세션과 HTTP 경로로 확인한다. */
@SpringBootTest(properties = {"spring.profiles.active=local"})
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AlertSettingApiTests {
  static final String URL = "/api/v1/alert-settings";

  @Autowired MockMvc mvc;
  @Autowired JdbcTemplate jdbc;
  @Autowired PasswordEncoder encoder;
  @Autowired AlertSettingCatalog catalog;
  @MockitoBean AnalysisScheduler scheduler;
  MockHttpSession session;
  String token;

  /** 사람이 만든 설정(초안 포함)을 지우고 처음부터 있는 기본값 줄만 ACTIVE 로 남긴다. */
  @BeforeEach
  @AfterEach
  void reset() {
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
    // 아직 제공하지 않는 방식, 없는 방식
    send(post(URL + "/validate"), Map.of("method", "SIMPLE_LINK"))
        .andExpect(jsonPath("$.ok").value(false))
        .andExpect(jsonPath("$.problems[0].field").value("method"));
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
    send(put(URL + "/draft"), Map.of("method", "SIMPLE_LINK")).andExpect(status().isBadRequest());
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
