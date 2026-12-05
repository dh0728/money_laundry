package com.moneylaundry.api.review;

import com.moneylaundry.api.analysis.worker.PythonAnalysisExecutor;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionalEventListener;
import tools.jackson.databind.ObjectMapper;

/**
 * Alert 유형 재판정. 직원이 거래를 빼거나 옮기면 구성이 바뀐 Alert(빼면 1건, 옮기면 2건)만 Alert 유형 모델에 다시 보낸다.
 *
 * <p>review.alerts.type_status: PENDING 재판정 대기 → RUNNING 재판정 중 → JUDGED(새 유형) 또는 FAILED(앞의 유형을 그대로
 * 보인다). type_request 는 재판정 요청마다 1씩 오르고, 결과는 보낼 때의 번호가 그대로일 때만 저장한다. 그사이 다시 고친 Alert 는 PENDING 으로 남아
 * 다음 차례에 새 구성으로 판정한다. 모델 호출은 밤 분석과 같은 길(워커 → S3 → 추론 서버)이고, 입력은 Alert 의 현재 핵심 거래(SEED ·
 * CONNECTION)와 그 계좌 소유주들의 판정일 앞 거래다. 추론 서버 설정이 없으면 대기로 둔다.
 */
@Service
public class AlertTypeRejudge {
  private static final Logger log = LoggerFactory.getLogger(AlertTypeRejudge.class);
  static final String ENTRY = "alert_type_rejudge_entry.py";

  /** 한 번에 보내는 Alert 수. 거래를 고치는 동작 하나가 바꾸는 Alert 는 2건 이하다. */
  private static final int BATCH = 20;

  /** 구성이 바뀐 Alert. 거래 편집이 커밋된 뒤에 재판정을 시작한다. */
  public record Requested(List<Long> alertIds) {}

  private final JdbcTemplate jdbc;
  private final PythonAnalysisExecutor worker;
  private final boolean configured;
  private final Duration timeout;
  private final ObjectMapper json = new ObjectMapper();
  private final ExecutorService runner =
      Executors.newSingleThreadExecutor(
          task -> {
            var thread = new Thread(task, "alert-type-rejudge");
            thread.setDaemon(true);
            return thread;
          });

  public AlertTypeRejudge(
      JdbcTemplate jdbc,
      PythonAnalysisExecutor worker,
      @Value("${app.inference.url:}") String inferenceUrl,
      @Value("${app.alert-type.rejudge-timeout:PT20M}") Duration timeout) {
    this.jdbc = jdbc;
    this.worker = worker;
    this.configured = !inferenceUrl.isBlank();
    this.timeout = timeout;
  }

  @TransactionalEventListener
  public void requested(Requested event) {
    if (configured) runner.submit(this::drain);
  }

  /** 서버를 다시 띄웠거나 공개 때 대기로 둔 Alert 도 판정한다. 너무 오래 RUNNING 인 것은 끊긴 것으로 보고 다시 보낸다. */
  @Scheduled(fixedDelay = 60000, initialDelay = 30000)
  public void sweep() {
    if (!configured) return;
    jdbc.update(
        "update review.alerts set type_status='PENDING' where type_status='RUNNING' and type_status_at<now()-?::interval",
        timeout.plusMinutes(5).toSeconds() + " seconds");
    runner.submit(this::drain);
  }

  @jakarta.annotation.PreDestroy
  void stop() {
    runner.shutdownNow();
  }

  /** 대기 중인 Alert 를 BATCH 건씩 판정한다. 한 스레드에서만 돈다. */
  void drain() {
    try {
      List<Map<String, Object>> claimed;
      while (!(claimed = claim()).isEmpty()) judge(claimed);
    } catch (RuntimeException e) {
      log.error("Alert type rejudge stopped: {}", e.getClass().getSimpleName());
    }
  }

  private List<Map<String, Object>> claim() {
    return jdbc.queryForList(
        """
        update review.alerts a set type_status='RUNNING' from (
          select alert_id from review.alerts where type_status='PENDING' order by type_status_at,alert_id
          limit ? for update skip locked) d
        where a.alert_id=d.alert_id returning a.alert_id,a.type_request,a.type_status_at
        """,
        BATCH);
  }

  private void judge(List<Map<String, Object>> claimed) {
    long started = System.nanoTime();
    var requests = new HashMap<Long, Long>();
    for (var row : claimed)
      requests.put(
          ReviewJson.number(row.get("alert_id")), ReviewJson.number(row.get("type_request")));
    Long[] ids = requests.keySet().toArray(Long[]::new);
    var cores = new TreeMap<Long, List<Long>>();
    for (var row :
        jdbc.queryForList(
            """
            select case_id,tx_id from review.current_members
            where case_id=any(?) and review_role='SUBJECT' and state not in ('EXCLUDED','TRANSFERRED')
            order by case_id,tx_id
            """,
            (Object) ids))
      cores
          .computeIfAbsent(ReviewJson.number(row.get("case_id")), key -> new ArrayList<>())
          .add(ReviewJson.number(row.get("tx_id")));
    // 핵심 거래가 남지 않은 Alert 는 판정할 것이 없어 유형을 비운다.
    for (long id : requests.keySet())
      if (!cores.containsKey(id))
        jdbc.update(
            """
            update review.alerts set type_code=null,type_probability=null,type_probabilities=null,
              type_model_version=null,type_status='JUDGED',type_status_at=now()
            where alert_id=? and type_request=? and type_status='RUNNING'
            """,
            id,
            requests.get(id));
    if (cores.isEmpty()) return;
    String outcome = "FAILED";
    Path folder = null;
    try {
      var request = new LinkedHashMap<String, Object>();
      var latest =
          jdbc.queryForMap(
              """
              select r.job_id,r.run_id from review.alert_versions v join analysis.runs r using(run_id)
              where v.alert_id=any(?) order by r.input_seq desc nulls last,v.created_at desc limit 1
              """,
              (Object) cores.keySet().toArray(Long[]::new));
      request.put("jobId", latest.get("job_id"));
      request.put("runId", latest.get("run_id").toString());
      request.put(
          "alerts",
          cores.entrySet().stream()
              .map(e -> Map.of("alertId", e.getKey(), "txIds", e.getValue()))
              .toList());
      request.put("contextTxIds", context(cores.values().stream().flatMap(List::stream).toList()));
      folder = Files.createDirectories(worker.workerStorage().resolve("rejudge-requests"));
      folder = Files.createTempDirectory(folder, "request-");
      Path input = folder.resolve("request.json"), output = folder.resolve("result.json");
      json.writeValue(input.toFile(), request);
      var process =
          worker
              .workerEntry(
                  ENTRY, List.of("--request", input.toString(), "--result", output.toString()))
              .start();
      if (!process.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS)) {
        process.descendants().forEach(ProcessHandle::destroyForcibly);
        process.destroyForcibly();
        outcome = "TIMEOUT";
      } else if (process.exitValue() != 0 || !Files.isRegularFile(output)) {
        outcome = "EXIT_" + process.exitValue();
      } else {
        save(json.readValue(output.toFile(), Map.class), requests, cores.keySet());
        outcome = "JUDGED";
      }
    } catch (Exception e) {
      if (e instanceof InterruptedException) Thread.currentThread().interrupt();
      outcome = e.getClass().getSimpleName();
    } finally {
      if (!"JUDGED".equals(outcome))
        // 앞의 유형을 그대로 두고 재판정 실패로 표시한다. 그사이 다시 고쳤으면 대기 상태가 그대로 남는다.
        for (long id : cores.keySet())
          jdbc.update(
              "update review.alerts set type_status='FAILED',type_status_at=now() where alert_id=? and type_request=? and type_status='RUNNING'",
              id,
              requests.get(id));
      delete(folder);
      // 원문·확률은 남기지 않는다. 지연 측정을 위해 건수·결과·걸린 시간만 남긴다.
      log.info(
          "Alert type rejudge: alerts={}, outcome={}, elapsedMs={}",
          cores.size(),
          outcome,
          TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started));
    }
  }

  /** 모델이 읽는 주변 거래: 핵심 거래 계좌의 소유주들이 가진 모든 계좌의, 마지막 핵심 거래 전 62일부터 2일 뒤까지의 거래. */
  private List<Long> context(List<Long> core) {
    return jdbc.queryForList(
        """
        with core as (select t.* from ledger.transactions t where t.tx_id=any(?)),
        owners as (select a.owner_id from core.accounts a join core c on a.account_id in (c.from_account_id,c.to_account_id)),
        accounts as (select distinct a.account_id from core.accounts a join owners o using(owner_id)),
        span as (select max(occurred_at)-interval '62 days' as lo,max(occurred_at)+interval '2 days' as hi from core)
        select t.tx_id from ledger.transactions t join accounts a on a.account_id=t.from_account_id, span s
        where t.occurred_at>=s.lo and t.occurred_at<s.hi
        union
        select t.tx_id from ledger.transactions t join accounts a on a.account_id=t.to_account_id, span s
        where t.occurred_at>=s.lo and t.occurred_at<s.hi
        """,
        Long.class,
        (Object) core.toArray(Long[]::new));
  }

  @SuppressWarnings("unchecked")
  private void save(Map<String, Object> result, Map<Long, Long> requests, Set<Long> sent) {
    String model = (String) result.get("modelVersion");
    var entries = (List<Map<String, Object>>) result.get("types");
    // 보낸 Alert 마다 결과가 하나씩 있어야 한다. 하나라도 어긋나면 모두 재판정 실패로 둔다.
    if (model == null
        || !new HashSet<>(entries.stream().map(e -> ReviewJson.number(e.get("alertId"))).toList())
            .equals(sent)
        || entries.size() != sent.size())
      throw new IllegalStateException("ALERT_TYPE_RESULT_INVALID");
    for (var entry : entries) {
      long id = ReviewJson.number(entry.get("alertId"));
      var probabilities = (Map<String, Object>) entry.get("probabilities");
      // 가장 높은 확률의 유형. 같으면 모델의 유형 순서가 앞선 것.
      String code = null;
      double best = -1;
      for (String candidate : AlertTypeView.CODES)
        if (probabilities.get(candidate) instanceof Number n && n.doubleValue() > best) {
          code = candidate;
          best = n.doubleValue();
        }
      if (code == null || !requests.containsKey(id))
        throw new IllegalStateException("ALERT_TYPE_RESULT_INVALID");
      jdbc.update(
          """
          update review.alerts set type_code=?,type_probability=?,type_probabilities=?::jsonb,type_model_version=?,
            type_status='JUDGED',type_status_at=now()
          where alert_id=? and type_request=? and type_status='RUNNING'
          """,
          code,
          best,
          json.writeValueAsString(probabilities),
          model,
          id,
          requests.get(id));
    }
  }

  private static void delete(Path folder) {
    if (folder == null) return;
    try (var paths = Files.walk(folder)) {
      paths.sorted(Comparator.reverseOrder()).forEach(path -> path.toFile().delete());
    } catch (Exception ignored) {
      // 임시 요청 파일만 남는다. 다음 정리에서 지운다.
    }
  }
}
