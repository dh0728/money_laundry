package com.moneylaundry.api.review;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import java.util.*;
import org.junit.jupiter.api.Test;

class CaseSummaryTests {
  private Map<String, Object> member(long id, String state, Object usd) {
    var t = new HashMap<String, Object>();
    t.put("amountUsd", usd);
    return Map.of("txId", id, "reviewRole", "CONTEXT", "state", state, "transaction", t);
  }

  @Test
  void sumsStoredUsdOnceAndExcludesRemovedTransactions() {
    var first = member(1, "PENDING", "1.25");
    var summary =
        CaseSummary.summarize(
            List.of(
                first,
                first,
                member(2, "PENDING", 2.75),
                member(3, "EXCLUDED", 500),
                member(4, "TRANSFERRED", 500)));
    assertThat((BigDecimal) summary.get("totalAmountUsd")).isEqualByComparingTo("4");
    assertThat(summary.get("txCount")).isEqualTo(2);
  }

  @Test
  void missingOrInvalidUsdDoesNotProducePartialTotal() {
    for (Object usd : Arrays.asList(null, "", "bad")) {
      assertThat(
              CaseSummary.summarize(List.of(member(1, "PENDING", 5), member(2, "PENDING", usd)))
                  .get("totalAmountUsd"))
          .isNull();
    }
  }

  @Test
  void emptyAndZeroTotalsRemainZero() {
    assertThat(CaseSummary.summarize(List.of()).get("totalAmountUsd")).isEqualTo(BigDecimal.ZERO);
    assertThat(
            (BigDecimal)
                CaseSummary.summarize(List.of(member(1, "PENDING", "0"))).get("totalAmountUsd"))
        .isEqualByComparingTo("0");
  }

  private Map<String, Object> seed(long id, Object... probabilities) {
    var scores = new HashMap<String, Object>();
    for (int i = 0; i < probabilities.length; i += 2)
      scores.put((String) probabilities[i], probabilities[i + 1]);
    var t = new HashMap<String, Object>();
    t.put("amountUsd", "1");
    t.put("role", "SEED");
    t.put("scores", scores);
    return Map.of("txId", id, "reviewRole", "CONTEXT", "state", "PENDING", "transaction", t);
  }

  @Test
  void primaryTypeMultipliesSeedProbabilitiesInsteadOfCountingTopVotes() {
    var summary =
        CaseSummary.summarize(
            List.of(
                seed(1, "p_1", .5, "p_5", .4, "p_0", .1),
                seed(2, "p_1", .5, "p_5", .4, "p_0", .1),
                seed(3, "p_5", .9, "p_0", .1)));
    assertThat(summary.get("primaryType")).isEqualTo("Cycle");
    assertThat((double) summary.get("typeShare")).isEqualTo(1.0 / 3);
  }

  @Test
  void nonPatternTopSeedsAndBipartiteStackProbabilitiesAreLeftOut() {
    var summary =
        CaseSummary.summarize(
            List.of(
                seed(1, "p_7", .9, "p_1", .06, "p_0", .04),
                seed(2, "p_8", .9, "p_0", .06, "p_6", .04),
                seed(3, "p_0", .9, "p_6", .1)));
    assertThat(summary.get("primaryType")).isEqualTo("Fan-out");
    assertThat((double) summary.get("typeShare")).isEqualTo(1.0 / 3);
    assertThat(CaseSummary.summarize(List.of(seed(1, "p_0", .9, "p_6", .1))).get("primaryType"))
        .isEqualTo("패턴 미특정");
  }

  /** 근거의 seeds[] 한 줄. rules 가 null 이면 룰이 고르지 않은 씨앗이다. */
  private Map<String, Object> seedLine(
      long id, double score, List<Integer> rules, boolean ruleOnly) {
    var seed = new HashMap<String, Object>();
    seed.put("txId", id);
    seed.put("score", score);
    seed.put("threshold", .7);
    if (rules != null) seed.put("rules", rules);
    if (ruleOnly) seed.put("ruleOnly", true);
    return seed;
  }

  private Map<String, Object> transaction(long id, String role, double score) {
    var t = new HashMap<String, Object>();
    t.put("txId", id);
    t.put("role", role);
    t.put("amountUsd", "1");
    t.put("scores", new HashMap<>(Map.of("p_laundering", score)));
    return t;
  }

  @Test
  void seedSourcesComeFromTheEvidenceSeedsAndAreCountedPerCase() {
    var transactions =
        List.of(
            transaction(1, "SEED", .9), // 모델만
            transaction(2, "SEED", .9), // 모델 + 룰
            transaction(3, "SEED", .01), // 룰만
            transaction(4, "SEED", .2), // 씨앗 보강
            transaction(5, "SEED", .2), // 씨앗 보강 + 룰
            transaction(6, "CONNECTION", .3),
            transaction(7, "CONTEXT", .9));
    var evidence = new HashMap<String, Object>();
    evidence.put(
        "seeds",
        List.of(
            seedLine(1, .9, null, false),
            seedLine(2, .9, List.of(7), false),
            seedLine(3, .01, List.of(7, 8), true),
            seedLine(4, .2, null, false),
            seedLine(5, .2, List.of(7), false)));
    evidence.put("transactions", transactions);
    CaseSummary.annotateSuspicion(evidence, .7);
    assertThat(transactions.stream().map(t -> t.get("seedSource")).toList())
        .containsExactly("MODEL", "BOTH", "RULE", "PROMOTED", "BOTH", null, null);
    // 점수가 임계값 미만이어도 씨앗 보강과 룰만 고른 씨앗은 서로 다른 출처다
    assertThat(transactions.stream().map(t -> t.get("isSuspicious")).toList())
        .containsExactly(true, true, false, false, false, false, true);

    var members = new ArrayList<Map<String, Object>>();
    for (var t : transactions)
      members.add(
          Map.of(
              "txId",
              t.get("txId"),
              "reviewRole",
              "CONTEXT",
              "state",
              "PENDING",
              "transaction",
              t));
    var summary = CaseSummary.summarize(members);
    assertThat(summary.get("seedCount")).isEqualTo(5);
    // 씨앗 보강은 모델 쪽으로 센다
    assertThat(summary.get("seedSources")).isEqualTo(Map.of("both", 2, "model", 2, "rule", 1));
    // 룰 씨앗이 생기기 전의 근거(출처를 붙이지 않은 씨앗)는 모델로 센다
    assertThat(CaseSummary.summarize(List.of(seed(1, "p_0", .9), seed(2, "p_0", .9))))
        .containsEntry("seedSources", Map.of("both", 0, "model", 2, "rule", 0));
    assertThat(CaseSummary.summarize(List.of()))
        .containsEntry("seedSources", Map.of("both", 0, "model", 0, "rule", 0));
  }

  @Test
  void exactlyEqualProductsAreMixed() {
    var summary =
        CaseSummary.summarize(
            List.of(seed(1, "p_1", .6, "p_2", .4), seed(2, "p_2", .6, "p_1", .4)));
    assertThat(summary.get("primaryType")).isEqualTo("혼합");
    assertThat((double) summary.get("typeShare")).isZero();
  }
}
