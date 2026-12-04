package com.moneylaundry.api.analysis.worker;

import com.moneylaundry.api.analysis.AnalysisDeferred;
import com.moneylaundry.api.analysis.AnalysisFailure;
import com.moneylaundry.api.analysis.AnalysisStage;
import com.moneylaundry.api.analysis.AnalysisStageExecutor;
import com.moneylaundry.api.rules.engine.AlertInputStep;
import com.moneylaundry.api.rules.engine.RuleRunStep;
import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.jdbc.autoconfigure.JdbcConnectionDetails;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * 분석 단계를 Python 워커 하위 프로세스로 실행한다. 단계에 필요한 DB 계정·키만 넘기고 종료 코드를 실패 종류로 바꾸며, 완료는 워커가 저장한 체크포인트로만 인정한다.
 */
@Component
public class PythonAnalysisExecutor implements AnalysisStageExecutor {
  private final String python;
  private final String script;
  private final Duration timeout;
  private final JdbcTemplate jdbc;
  private final JdbcConnectionDetails database;
  private final String mode;
  private final String storage;
  private java.util.Map<String, String> remoteEnvironment = java.util.Map.of();
  private String analysisUser = "";
  private String analysisPassword = "";
  private RuleRunStep ruleRunStep;
  private AlertInputStep alertInputStep;

  /** 룰 일일 실행. ALERTS 단계에서 워커를 띄우기 직전에 돈다. */
  @Autowired
  void configureRules(RuleRunStep step) {
    ruleRunStep = step;
  }

  /** Alert 생성 설정 고정. ALERTS 단계에서 워커를 띄우기 직전에 돈다. */
  @Autowired
  void configureAlertInput(AlertInputStep step) {
    alertInputStep = step;
  }

  @Autowired
  public void configureDatabase(
      @Value("${app.worker.db-username:}") String username,
      @Value("${app.worker.db-password:}") String password) {
    analysisUser = username;
    analysisPassword = password;
  }

  @Autowired
  void configureRemote(
      @Value("${app.inference.url:}") String url,
      @Value("${app.inference.token:}") String token,
      @Value("${app.inference.ca-file:}") String caFile,
      @Value("${app.s3.bucket:}") String bucket,
      @Value("${app.s3.prefix:}") String prefix,
      @Value("${app.s3.region:ap-northeast-2}") String region) {
    remoteEnvironment =
        java.util.Map.of(
            "INFERENCE_API_URL",
            url,
            "INFERENCE_API_TOKEN",
            token,
            "INFERENCE_CA_FILE",
            caFile,
            "S3_BUCKET",
            bucket,
            "S3_PREFIX",
            prefix,
            "AWS_REGION",
            region);
  }

  @Autowired
  public PythonAnalysisExecutor(
      @Value("${app.worker.python}") String python,
      @Value("${app.worker.script}") String script,
      @Value("${app.worker.timeout}") Duration timeout,
      JdbcTemplate jdbc,
      JdbcConnectionDetails database,
      @Value("${app.worker.mode:unconfigured}") String mode,
      @Value("${app.storage-dir}") String storage) {
    this.python = python;
    this.script = script;
    this.timeout = timeout;
    this.jdbc = jdbc;
    this.database = database;
    this.mode = mode;
    this.storage = storage;
  }

  public PythonAnalysisExecutor(String python, String script, Duration timeout) {
    this(python, script, timeout, null, null, "unconfigured", ".");
  }

  public static String workerDatabaseUrl(String jdbcUrl) {
    if (!jdbcUrl.startsWith("jdbc:postgresql://"))
      throw new AnalysisFailure("WORKER_DB_CONFIGURATION", AnalysisFailure.Kind.PERMANENT);
    String[] parts = jdbcUrl.substring(5).split("\\?", 2);
    if (parts.length == 1) return parts[0];
    // JDBC-only logging option is not a libpq connection option. Preserve TLS options.
    String query =
        Arrays.stream(parts[1].split("&"))
            .filter(value -> !value.startsWith("loggerLevel="))
            .collect(Collectors.joining("&"));
    return parts[0] + (query.isEmpty() ? "" : "?" + query);
  }

  private String checkpoint(Context context) {
    if (jdbc == null
        || context.runId() == null
        || !List.of(
                AnalysisStage.FEATURES,
                AnalysisStage.INFERENCE,
                AnalysisStage.SCORES,
                AnalysisStage.ALERTS,
                AnalysisStage.ALERT_TYPES)
            .contains(context.stage())) return null;
    var rows =
        jdbc.queryForList(
            """
        select s.artifact from analysis.stage_results s
        join analysis.runs r on r.run_id=s.run_id
        join analysis.jobs b on b.job_id=r.job_id and b.current_run_id=r.run_id
        where b.job_id=? and b.status='RUNNING' and b.current_stage=?
          and b.execution_id=? and s.execution_id=? and s.run_id=?
          and s.stage=? and s.completed and r.status in ('READY','ACTIVE')
          and (s.stage='ALERTS'
               -- Alert 유형 판정: 판정할 Alert가 없으면 모델 작업이 없고, 있으면 그 작업이 끝나 있어야 한다.
               or (s.stage='ALERT_TYPES' and not exists(select 1 from analysis.model_tasks m where m.run_id=r.run_id
                 and m.model_kind='ALERT_TYPE' and not (m.phase='DONE' and m.status='SUCCEEDED' and m.result_artifact is not null)))
               or (select count(*) from analysis.model_tasks m where m.run_id=r.run_id and m.model_kind='BINARY'
               and ((s.stage='FEATURES' and m.phase='PUBLISH' and m.status='READY' and m.input_artifact is not null)
                 or (s.stage in ('INFERENCE','SCORES') and m.phase='DONE' and m.status='SUCCEEDED' and m.result_artifact is not null)))=1)
        """,
            String.class,
            context.jobId(),
            context.stage().name(),
            context.executionId(),
            context.executionId(),
            context.runId(),
            context.stage().name());
    return rows.isEmpty() ? null : rows.getFirst();
  }

  /** 워커 저장 폴더. 워커 프로세스의 WORKER_STORAGE_DIR 이다. */
  public Path workerStorage() {
    return Path.of(storage).toAbsolutePath().resolve("worker");
  }

  /**
   * 분석 워커와 같은 인터프리터·DB 계정·추론 설정으로 worker 폴더의 다른 진입점을 띄울 준비를 한다(Alert 유형 재판정). 출력은 버린다: 워커 출력에 원문이
   * 섞일 수 있다.
   */
  public ProcessBuilder workerEntry(String entry, List<String> arguments) {
    var command =
        new ArrayList<>(List.of(python, "-B", Path.of(script).resolveSibling(entry).toString()));
    command.addAll(arguments);
    return worker(command)
        .redirectOutput(ProcessBuilder.Redirect.DISCARD)
        .redirectError(ProcessBuilder.Redirect.DISCARD);
  }

  private ProcessBuilder worker(List<String> command) {
    var builder = new ProcessBuilder(command);
    builder.environment().put("WORKER_MODE", mode);
    builder.environment().putAll(remoteEnvironment);
    if (database != null) {
      if (analysisUser.isBlank() || analysisPassword.isBlank())
        throw new AnalysisFailure("WORKER_DB_CONFIGURATION", AnalysisFailure.Kind.PERMANENT);
      builder.environment().put("WORKER_DB_URL", workerDatabaseUrl(database.getJdbcUrl()));
      builder.environment().put("WORKER_DB_USER", analysisUser);
      builder.environment().put("WORKER_DB_PASSWORD", analysisPassword);
      // Child processes inherit the API environment unless these are explicitly removed.
      builder
          .environment()
          .keySet()
          .removeIf(
              key ->
                  key.startsWith("INGEST_")
                      || key.startsWith("SPRING_DATASOURCE_")
                      || key.equals("DB_PASSWORD")
                      || key.equals("DB_USERNAME")
                      || key.equals("DB_URL")
                      || key.equals("PGPASSWORD")
                      || key.equals("PGUSER")
                      || key.startsWith("APP_INGEST_")
                      || key.equals("SPRING_APPLICATION_JSON"));
      builder.environment().put("WORKER_STORAGE_DIR", workerStorage().toString());
    }
    return builder;
  }

  @Override
  public void commit(Context context, Result result) {
    if (!result.artifact().equals(checkpoint(context)))
      throw new AnalysisFailure("WORKER_CHECKPOINT_MISSING", AnalysisFailure.Kind.PERMANENT);
  }

  @Override
  public Result prepare(Context context) {
    long startedNanos = System.nanoTime();
    Process process = null;
    try {
      // ALERTS 단계에서 워커를 띄우기 전에 워커가 읽을 것을 이 분석에 고정한다. 고정하지 못하면 단계를 다시 시도한다.
      boolean alerts = context.stage() == AnalysisStage.ALERTS && context.runId() != null;
      // ① 적용 중인 Alert 생성 설정
      if (alerts && alertInputStep != null) {
        try {
          alertInputStep.freeze(context.runId());
        } catch (org.springframework.dao.DataAccessException e) {
          throw new AnalysisFailure("DB_UNAVAILABLE", AnalysisFailure.Kind.CONNECTION);
        }
      }
      // ② 운영 · 시험 운영 룰의 적중을 Alert 생성 전에 저장한다. 룰이 실패해도 이 단계는 계속한다(RuleRunStep 이 예외를 던지지 않는다).
      if (alerts && ruleRunStep != null) ruleRunStep.run(context.runId());
      // ③ 룰 씨앗: THEN 이 "Alert 생성"인 룰의 운영 적중의 근거 거래. ②가 끝난 뒤의 적중으로 고정한다.
      if (alerts && alertInputStep != null) {
        try {
          alertInputStep.freezeRuleSeeds(context.runId());
        } catch (org.springframework.dao.DataAccessException e) {
          throw new AnalysisFailure("DB_UNAVAILABLE", AnalysisFailure.Kind.CONNECTION);
        }
      }
      // Alert 유형 판정의 같은 밤 자동 재시도: 앞 시도에서 실패로 끝난 유형 모델 작업을 새 회차로 연다.
      if (context.stage() == AnalysisStage.ALERT_TYPES
          && jdbc != null
          && context.runId() != null
          && Boolean.TRUE.equals(
              jdbc.queryForObject(
                  "select exists(select 1 from analysis.jobs where job_id=? and status='RUNNING' and current_stage='ALERT_TYPES' and execution_id=? and current_run_id=?)",
                  Boolean.class,
                  context.jobId(),
                  context.executionId(),
                  context.runId())))
        com.moneylaundry.api.analysis.AnalysisService.reopenFailedModels(
            jdbc, context.jobId(), "ALERT_TYPE");
      var command =
          new ArrayList<>(
              List.of(
                  python,
                  "-B",
                  script,
                  "--job-id",
                  Long.toString(context.jobId()),
                  "--stage",
                  context.stage().name(),
                  "--execution-id",
                  context.executionId().toString()));
      if (context.runId() != null) {
        command.add("--run-id");
        command.add(context.runId().toString());
      }
      process =
          worker(command)
              .redirectOutput(ProcessBuilder.Redirect.DISCARD)
              .redirectError(ProcessBuilder.Redirect.DISCARD)
              .start();
      if (!process.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS))
        throw new AnalysisFailure("WORKER_TIMEOUT", AnalysisFailure.Kind.COMPUTATION);
      String saved = checkpoint(context);
      if (saved != null) return new Result(saved);
      // 모델을 기다리는 단계(이진 판정은 INFERENCE, Alert 유형 판정은 ALERT_TYPES)의 76은 실패가 아니라 대기다.
      String waitingModel =
          context.stage() == AnalysisStage.INFERENCE
              ? "BINARY"
              : context.stage() == AnalysisStage.ALERT_TYPES ? "ALERT_TYPE" : null;
      if (process.exitValue() == 76
          && waitingModel != null
          && jdbc != null
          && context.runId() != null
          && jdbc.queryForObject(
              "select count(*)=1 and count(*) filter(where status in ('WAITING','RETRY_WAIT','ACTIVE'))>0 from analysis.model_tasks where run_id=? and model_kind=?",
              Boolean.class,
              context.runId(),
              waitingModel)) throw new AnalysisDeferred();
      if (process.exitValue() == 77 && context.stage() == AnalysisStage.ALERT_TYPES)
        // 공개를 미루고 같은 밤에 다시 시도한다. 세 번째 실패에서 멈추고, 재개하면 이 단계부터 다시 한다.
        throw new AnalysisFailure("ALERT_TYPE_FAILED", AnalysisFailure.Kind.COMPUTATION);
      if (process.exitValue() == 77) {
        boolean invalidScores =
            jdbc != null
                && context.runId() != null
                && jdbc.queryForObject(
                    "select exists(select 1 from analysis.model_tasks where run_id=? and status='FAILED' and error_code='RESULT_INVALID')",
                    Boolean.class,
                    context.runId());
        throw new AnalysisFailure(
            invalidScores ? "SCORES_MISMATCH" : "MODEL_TASK_FAILED",
            AnalysisFailure.Kind.PERMANENT);
      }
      if (process.exitValue() == 78)
        throw new AnalysisFailure("PIPELINE_NOT_CONFIGURED", AnalysisFailure.Kind.PERMANENT);
      if (process.exitValue() == 80)
        throw new AnalysisFailure("ALERT_ASSIGNEE_UNAVAILABLE", AnalysisFailure.Kind.PERMANENT);
      if (process.exitValue() == 75)
        throw new AnalysisFailure("DB_UNAVAILABLE", AnalysisFailure.Kind.CONNECTION);
      if (process.exitValue() == 79)
        throw new AnalysisFailure("RUN_FENCED", AnalysisFailure.Kind.PERMANENT);
      if (process.exitValue() == 65)
        throw new AnalysisFailure("WORKER_INPUT_INVALID", AnalysisFailure.Kind.PERMANENT);
      if (process.exitValue() == 74)
        throw new AnalysisFailure("WORKER_STORAGE_UNAVAILABLE", AnalysisFailure.Kind.COMPUTATION);
      // Record only process metadata; raw worker output may contain private data.
      org.slf4j.LoggerFactory.getLogger(PythonAnalysisExecutor.class)
          .error(
              "Worker exited without checkpoint: jobId={}, stage={}, exitCode={} (137 may indicate SIGKILL/OOM)",
              context.jobId(),
              context.stage(),
              process.exitValue());
      // Exit zero alone cannot advance a stage without a persisted checkpoint.
      throw new AnalysisFailure("WORKER_PROTOCOL_NOT_CONNECTED", AnalysisFailure.Kind.PERMANENT);
    } catch (IOException e) {
      throw new AnalysisFailure("WORKER_UNAVAILABLE", AnalysisFailure.Kind.PERMANENT);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new AnalysisFailure("WORKER_INTERRUPTED", AnalysisFailure.Kind.COMPUTATION);
    } finally {
      org.slf4j.LoggerFactory.getLogger(PythonAnalysisExecutor.class)
          .info(
              "Worker stage attempt: jobId={}, runId={}, stage={}, elapsedMs={}",
              context.jobId(),
              context.runId(),
              context.stage(),
              TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedNanos));
      if (process != null && process.isAlive()) {
        var descendants = process.descendants().toList();
        descendants.forEach(ProcessHandle::destroyForcibly);
        process.destroyForcibly();
        boolean interrupted = Thread.interrupted();
        try {
          process.waitFor(5, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
          interrupted = true;
        } finally {
          if (interrupted) Thread.currentThread().interrupt();
        }
      }
    }
  }
}
