package com.moneylaundry.api.review;

import com.moneylaundry.api.common.BusinessTime;
import java.math.BigDecimal;
import java.util.*;

/** Summaries of observed evidence, never probabilities of an entire case. */
public final class CaseSummary {
  private CaseSummary() {}

  public static final String[] TYPES = {
    "NON_PATTERN",
    "Fan-out",
    "Fan-in",
    "Gather-scatter",
    "Scatter-gather",
    "Cycle",
    "Random",
    "Bipartite",
    "Stack"
  };

  public static int type(Map<String, Object> scores) {
    int best = 0;
    for (int i = 1; i < 9; i++) if (score(scores, "p_" + i) > score(scores, "p_" + best)) best = i;
    return best;
  }

  /** Small floor so one zero probability does not zero out the whole product. */
  static final double TYPE_EPSILON = 1e-6;

  /** Top class among NON_PATTERN and the six pattern types; Bipartite and Stack are left out. */
  static int seedType(Map<String, Object> scores) {
    int best = 0;
    for (int i = 1; i <= 6; i++) if (score(scores, "p_" + i) > score(scores, "p_" + best)) best = i;
    return best;
  }

  static double score(Map<String, Object> s, String name) {
    return s.get(name) instanceof Number n ? n.doubleValue() : 0;
  }

  static BigDecimal amount(Object n) {
    return n == null ? BigDecimal.ZERO : new BigDecimal(n.toString());
  }

  /**
   * 씨앗을 누가 골랐는가. 근거의 seeds[] 한 줄로 정한다.
   *
   * <ul>
   *   <li>BOTH: 모델(또는 씨앗 보강)과 룰이 같이 골랐다. rules 가 있고 ruleOnly 가 아니다
   *   <li>RULE: 룰만 골랐다. rules 가 있고 ruleOnly 다
   *   <li>MODEL: 모델만 골랐다(점수 ≥ 임계값). 룰 씨앗이 생기기 전의 근거도 여기다
   *   <li>PROMOTED: 씨앗 보강으로 올렸다(점수 &lt; 임계값이고 룰이 고르지 않았다)
   * </ul>
   */
  static String seedSource(Map<String, Object> seed, double threshold) {
    if (seed.get("rules") instanceof List<?> rules && !rules.isEmpty())
      return Boolean.TRUE.equals(seed.get("ruleOnly")) ? "RULE" : "BOTH";
    double limit = seed.get("threshold") instanceof Number n ? n.doubleValue() : threshold;
    return seed.get("score") instanceof Number score && score.doubleValue() < limit
        ? "PROMOTED"
        : "MODEL";
  }

  /** 근거의 거래마다 의심 여부(isSuspicious)를 붙이고, 씨앗 거래에는 누가 골랐는지(seedSource)를 붙인다. */
  static void annotateSuspicion(Map<String, Object> evidence, double threshold) {
    var thresholds = new HashMap<Long, Double>();
    var sources = new HashMap<Long, String>();
    for (var seed : ReviewJson.rows(evidence.get("seeds"))) {
      if (seed.get("threshold") instanceof Number n)
        thresholds.put(ReviewJson.number(seed.get("txId")), n.doubleValue());
      sources.put(ReviewJson.number(seed.get("txId")), seedSource(seed, threshold));
    }
    for (var transaction : ReviewJson.rows(evidence.get("transactions"))) {
      if ("SEED".equals(transaction.get("role")))
        transaction.put(
            "seedSource",
            sources.getOrDefault(ReviewJson.number(transaction.get("txId")), "MODEL"));
      var scores = transaction.get("scores");
      transaction.put(
          "isSuspicious",
          scores == null
              ? null
              : score(ReviewJson.object(scores), "p_laundering")
                  >= thresholds.getOrDefault(
                      ReviewJson.number(transaction.get("txId")), threshold));
    }
  }

  public static Map<String, Object> summarize(List<Map<String, Object>> members) {
    Map<Long, Map<String, Object>> unique = new LinkedHashMap<>();
    for (var m : members)
      if (!Set.of("EXCLUDED", "TRANSFERRED").contains(m.getOrDefault("state", "PENDING")))
        unique.merge(
            ReviewJson.number(m.get("txId")),
            m,
            (a, b) -> "SUBJECT".equals(b.get("reviewRole")) ? b : a);
    Map<String, BigDecimal> totals = new TreeMap<>();
    Map<String, BigDecimal> received = new HashMap<>(), paid = new HashMap<>();
    Map<String, Integer> formats = new TreeMap<>(), types = new TreeMap<>(), days = new TreeMap<>();
    Map<String, BigDecimal> dayAmounts = new TreeMap<>();
    BigDecimal totalAmountUsd = BigDecimal.ZERO;
    boolean usdComplete = true;
    int seeds = 0;
    // 씨앗을 누가 골랐는가: 모델과 룰 둘 다 / 모델만(씨앗 보강 포함) / 룰만
    int bothSeeds = 0, modelSeeds = 0, ruleSeeds = 0;
    double risk = 0;
    int typedSeeds = 0;
    int[] seedTops = new int[7];
    double[] logProducts = new double[7];
    String first = null, last = null;
    for (var m : unique.values()) {
      var t = ReviewJson.object(m.get("transaction"));
      Object usd = t.get("amountUsd");
      if (usd == null || usd.toString().isBlank()) usdComplete = false;
      else {
        try {
          totalAmountUsd = totalAmountUsd.add(amount(usd));
        } catch (NumberFormatException e) {
          usdComplete = false;
        }
      }
      var scores = t.get("scores") == null ? null : ReviewJson.object(t.get("scores"));
      if ("SEED".equals(t.get("role"))) {
        seeds++;
        switch (String.valueOf(t.get("seedSource"))) {
          case "BOTH" -> bothSeeds++;
          case "RULE" -> ruleSeeds++;
          default -> modelSeeds++; // MODEL · PROMOTED, 그리고 출처를 붙이지 않은 거래
        }
        if (scores != null) {
          risk = Math.max(risk, score(scores, "p_laundering"));
          int top = seedType(scores);
          if (top > 0) {
            typedSeeds++;
            seedTops[top]++;
            for (int i = 1; i <= 6; i++)
              logProducts[i] += Math.log(score(scores, "p_" + i) + TYPE_EPSILON);
          }
        }
      }
      if (!"SUBJECT".equals(m.get("reviewRole"))) continue;
      String at = t.get("occurredAt").toString();
      if (first == null || at.compareTo(first) < 0) first = at;
      if (last == null || at.compareTo(last) > 0) last = at;
      String pc = t.get("paymentCurrency").toString().trim(),
          rc = t.get("receivingCurrency").toString().trim();
      BigDecimal p = amount(t.get("amountPaid")), r = amount(t.get("amountReceived"));
      totals.merge(pc, p, BigDecimal::add);
      paid.merge(t.get("fromAccountId") + "|" + pc, p, BigDecimal::add);
      received.merge(t.get("toAccountId") + "|" + rc, r, BigDecimal::add);
      formats.merge(t.get("paymentFormat").toString(), 1, Integer::sum);
      if (Boolean.TRUE.equals(t.get("isSuspicious"))) {
        String day = java.time.Instant.parse(at).atZone(BusinessTime.KST).toLocalDate().toString();
        days.merge(day, 1, Integer::sum);
        dayAmounts.merge(day + "|" + pc, p, BigDecimal::add);
        if (scores != null) types.merge(TYPES[type(scores)], 1, Integer::sum);
      }
    }
    List<Integer> winners = new ArrayList<>();
    if (typedSeeds > 0) {
      double best = Double.NEGATIVE_INFINITY;
      for (int i = 1; i <= 6; i++) best = Math.max(best, logProducts[i]);
      for (int i = 1; i <= 6; i++) if (logProducts[i] == best) winners.add(i);
    }
    var net = new TreeMap<String, BigDecimal>(received);
    paid.forEach((k, v) -> net.merge(k, v.negate(), BigDecimal::add));
    var concentrations = new TreeMap<String, Double>();
    Set<String> currencies = new TreeSet<>();
    received.keySet().forEach(k -> currencies.add(k.split("\\|")[1]));
    for (String c : currencies) {
      var values =
          received.entrySet().stream()
              .filter(e -> e.getKey().endsWith("|" + c))
              .map(Map.Entry::getValue)
              .sorted(Comparator.reverseOrder())
              .toList();
      double all = values.stream().mapToDouble(BigDecimal::doubleValue).sum();
      if (all > 0)
        concentrations.put(
            c, values.stream().limit(3).mapToDouble(BigDecimal::doubleValue).sum() / all);
    }
    var out = new LinkedHashMap<String, Object>();
    out.put("txCount", unique.size());
    out.put("totalAmountUsd", usdComplete ? totalAmountUsd : null);
    out.put(
        "subjectCount",
        unique.values().stream().filter(m -> "SUBJECT".equals(m.get("reviewRole"))).count());
    out.put("seedCount", seeds);
    var seedSources = new LinkedHashMap<String, Object>();
    seedSources.put("both", bothSeeds);
    seedSources.put("model", modelSeeds);
    seedSources.put("rule", ruleSeeds);
    out.put("seedSources", seedSources);
    out.put("riskScore", risk);
    out.put(
        "primaryType",
        winners.isEmpty() ? "패턴 미특정" : winners.size() > 1 ? "혼합" : TYPES[winners.getFirst()]);
    out.put(
        "typeShare",
        seeds == 0
            ? null
            : (double) (winners.size() == 1 ? seedTops[winners.getFirst()] : 0) / seeds);
    out.put("amountsByCurrency", totals);
    out.put("firstTxAt", first);
    out.put("lastTxAt", last);
    out.put("netFlows", net);
    out.put("topReceiverShare", concentrations);
    out.put(
        "topSenders",
        paid.entrySet().stream()
            .collect(
                java.util.stream.Collectors.groupingBy(
                    e -> e.getKey().split("\\|")[1],
                    TreeMap::new,
                    java.util.stream.Collectors.toList()))
            .values()
            .stream()
            .flatMap(
                entries ->
                    entries.stream()
                        .sorted(Map.Entry.<String, BigDecimal>comparingByValue().reversed())
                        .limit(10))
            .map(e -> Map.of("accountCurrency", e.getKey(), "amount", e.getValue()))
            .toList());
    out.put("paymentFormats", formats);
    out.put("dailySuspiciousCount", days);
    out.put("dailySuspiciousAmount", dayAmounts);
    out.put("typeDistribution", types);
    return out;
  }
}
