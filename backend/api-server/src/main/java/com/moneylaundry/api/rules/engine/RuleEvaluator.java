package com.moneylaundry.api.rules.engine;

import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * 룰을 원장에 돌린다. 계산은 PostgreSQL 이 하고 여기서는 순서만 잡는다.
 *
 * <p>임시 표를 쓴다. rule_busy(바쁜 계좌), rule_busy_side(바쁜 계좌 후보), rule_ftx(세는 거래를 통과한 거래),
 * rule_result(적중), 경로형은 rule_walk(길)도, 2홉형은 rule_edge · rule_hop · rule_leg(이을 거래)도, CYCLE 은
 * rule_edge · rule_core (순환에 들 수 있는 거래)도. 트랜잭션이 끝나면 사라지므로 모든 메서드는 한 트랜잭션 안에서 불러야 한다. 순서는 {@link
 * #begin} → {@link #busy} → {@link #filtered} → {@link #run} 이고, 세는 거래가 같으면 run 만 여러 번 불러도 된다.
 *
 * <p>룰 쿼리는 한 번에 하나만 돈다. 백테스트와 일일 실행은 {@link #enter} 로 같은 줄에 서고 끝나면 {@link #leave} 로 비킨다. 이 서버 안에서만
 * 지켜진다.
 */
@Component
public class RuleEvaluator {
  /** 쿼리 하나에 주는 시간. 넘으면 PostgreSQL 이 끊는다(SQLSTATE 57014). */
  public static final int STATEMENT_SECONDS = 120;

  /** 바쁜 계좌 후보를 다시 셀 때 그 쿼리에 주는 시간. 원장이 바뀐 뒤 처음 한 번만 돌고 읽는 양이 정해져 있어 넉넉히 준다. */
  public static final int CANDIDATE_SECONDS = 600;

  // 순환에 들 수 없는 거래 쌍을 걷어내는 횟수의 상한. 넘어도 덜 걷어냈을 뿐 결과는 같다
  private static final int PEEL_ROUNDS = 200;

  private final JdbcTemplate jdbc;
  private final int busyMax;
  private final int busyWindowMinutes;
  // 먼저 온 쪽이 먼저 돈다
  private final ReentrantLock queue = new ReentrantLock(true);

  public RuleEvaluator(
      JdbcTemplate jdbc,
      @Value("${app.rules.busy.max-transactions:512}") int busyMax,
      @Value("${app.rules.busy.window-minutes:4320}") int busyWindowMinutes) {
    this.jdbc = jdbc;
    this.busyMax = Math.max(0, busyMax);
    this.busyWindowMinutes = Math.max(1, busyWindowMinutes);
  }

  /** 바쁜 계좌 기준. 0 이면 바쁜 계좌를 두지 않는다. */
  public int busyMax() {
    return busyMax;
  }

  public int busyWindowMinutes() {
    return busyWindowMinutes;
  }

  /**
   * 차례를 기다린다. 들어갔으면 끝난 뒤 반드시 {@link #leave} 를 부른다.
   *
   * @param wait 기다릴 수 있는 시간. null 이면 차례가 올 때까지
   * @return 차례가 왔으면 true, wait 안에 오지 않았으면 false
   */
  public boolean enter(Duration wait) throws InterruptedException {
    if (wait == null) {
      queue.lockInterruptibly();
      return true;
    }
    return queue.tryLock(Math.max(0, wait.toMillis()), TimeUnit.MILLISECONDS);
  }

  public void leave() {
    queue.unlock();
  }

  /** 이 트랜잭션의 룰 쿼리가 DB 를 얼마나 쓸지 묶고, 결과 표를 만든다. */
  public void begin() {
    jdbc.execute("set local statement_timeout = '" + STATEMENT_SECONDS + "s'");
    // 화면 조회와 CPU 를 나눠 쓰므로 코어 하나만 쓴다
    jdbc.execute("set local max_parallel_workers_per_gather = 0");
    jdbc.execute(
        """
        create temp table rule_result(
          subject_id bigint not null, hit_date date not null, measured jsonb not null,
          tx_ids bigint[] not null, window_start timestamptz not null, window_end timestamptz not null
        ) on commit drop
        """);
  }

  /**
   * 바쁜 계좌 후보(방향별 전체 건수가 busyMax 를 넘는 계좌)를 rules.busy_candidates 에 맞춰 둔다. 후보는 원장과 busyMax 만 따르므로 원장이
   * 그대로면 다시 세지 않는다. 다시 세는 쿼리는 인덱스 두 개를 통째로 읽어서, 캐시에 없으면 몇 분이 걸린다(실제 원장에서 10초 ~ 4분).
   *
   * <p>원장이 그대로인지는 마지막 tx_id 와 끝난 업로드(수 · 마지막 번호)로 본다. 원장에 거래를 넣는 것은 적재뿐이고 적재가 끝나면 끝난 업로드가 하나 늘어난다.
   * 시연 초기화는 원장을 비우지만 번호를 이어 가므로 다시 적재한 원장과 표시가 겹치지 않는다. 표시를 먼저 읽고 센다. 그 사이에 적재가 끝나면 다음 실행이 한 번 더 셀
   * 뿐이다. 거래가 지워진 것을 놓쳐도 후보가 남을 뿐이고 바쁜 계좌는 {@link #busy} 가 다시 세므로 결과는 같다.
   *
   * <p>{@link #busy} 가 스스로 부르지만, 그 트랜잭션이 뒤에서 실패하면 센 것도 같이 사라진다. 그래서 백테스트와 일일 실행은 본 계산 앞에서 따로 한
   * 트랜잭션으로 불러 둔다.
   *
   * @return 다시 셌으면 true
   */
  public boolean candidates() {
    if (busyMax == 0 || candidatesFresh()) return false;
    // 같은 DB 를 쓰는 다른 서버와 겹치지 않게 줄을 선다. 기다리는 동안 그쪽이 끝냈으면 다시 세지 않는다
    jdbc.execute("select pg_advisory_xact_lock(hashtext('rules.busy_candidates'))");
    var mark = ledgerMark();
    if (candidatesFresh(mark)) return false;
    jdbc.execute("set local statement_timeout = '" + CANDIDATE_SECONDS + "s'");
    jdbc.update("delete from rules.busy_candidates");
    // side 0 은 보낸 쪽, 1 은 받은 쪽이다.
    jdbc.update(
        """
        insert into rules.busy_candidates(side, account_id)
        select 0 as side, from_account_id as account_id
        from ledger.transactions group by from_account_id having count(*) > %1$d
        union all
        select 1, to_account_id
        from ledger.transactions group by to_account_id having count(*) > %1$d
        """
            .formatted(busyMax));
    jdbc.update(
        """
        insert into rules.busy_candidate_state(id, busy_max, ledger_tx_id, uploads, last_upload_id, refreshed_at)
        values(true, ?, ?, ?, ?, clock_timestamp())
        on conflict (id) do update
        set busy_max = excluded.busy_max, ledger_tx_id = excluded.ledger_tx_id, uploads = excluded.uploads,
            last_upload_id = excluded.last_upload_id, refreshed_at = excluded.refreshed_at
        """,
        busyMax,
        mark.get("ledger_tx_id"),
        mark.get("uploads"),
        mark.get("last_upload_id"));
    jdbc.execute("set local statement_timeout = '" + STATEMENT_SECONDS + "s'");
    return true;
  }

  private boolean candidatesFresh() {
    return candidatesFresh(ledgerMark());
  }

  // 저장된 후보가 지금의 원장 · 기준으로 센 것인가
  private boolean candidatesFresh(Map<String, Object> mark) {
    Integer same =
        jdbc.queryForObject(
            "select count(*) from rules.busy_candidate_state where busy_max = ? and ledger_tx_id = ? and uploads = ? and last_upload_id = ?",
            Integer.class,
            busyMax,
            mark.get("ledger_tx_id"),
            mark.get("uploads"),
            mark.get("last_upload_id"));
    return same != null && same > 0;
  }

  // 원장이 바뀌었는지 알아보는 표시. 둘 다 인덱스 끝이나 작은 표만 읽는다.
  private Map<String, Object> ledgerMark() {
    return jdbc.queryForMap(
        """
        select (select coalesce(max(tx_id), 0) from ledger.transactions) as ledger_tx_id,
               count(*) as uploads, coalesce(max(upload_id), 0) as last_upload_id
        from ingest.uploads where status = 'COMPLETED'
        """);
  }

  /**
   * 바쁜 계좌 표를 만든다. 바쁜 계좌 = 어느 busyWindowMinutes 구간에서든 보낸 거래 또는 받은 거래(같은 방향)가 busyMax 건을 넘는 계좌. 세는 거래
   * 필터를 걸기 전의 원장 전체로 센다. 자기 자신에게 보낸 거래는 세지 않는다.
   *
   * <p>두 단계로 센다. 원장 전체의 구간 합을 구하면 거래가 몇 건뿐인 계좌까지 전부 정렬해야 해서 큰 원장에서 쿼리 한도를 넘는다. ① 방향별 전체 건수가 busyMax
   * 를 넘는 계좌만 후보로 추린다(전체 건수가 busyMax 이하면 어느 구간도 넘을 수 없고, 조건을 걸면 건수는 줄 뿐이라 빠지는 계좌가 없다) ② 후보의 거래만 읽어
   * 구간 합을 구한다. 결과는 원장 전체로 구한 것과 같다.
   *
   * <p>두 단계 모두 표를 읽지 않고 인덱스만 읽게 썼다(transactions_from_time, transactions_to_time,
   * transactions_pair_time). 후보는 거래가 몰린 계좌라 그 거래가 원장 전체에 흩어져 있고, 표에서 읽으면 캐시에 없을 때 디스크를 수십만 쪽 읽어 한도를
   * 넘는다. 그래서 인덱스에 없는 열을 쓰지 않는다. 받은 쪽은 받은 거래 전부에서 자기 자신에게 보낸 거래를 뺀다(받은 쪽 인덱스에는 보낸 계좌가 없다).
   *
   * <p>①의 후보는 {@link #candidates} 가 rules.busy_candidates 에 저장해 둔 것을 쓴다. ②는 검사 날짜에 따라 달라지므로 매번 센다.
   *
   * @param known 같은 실행에서 이미 구한 목록. null 이면 원장에서 다시 센다
   * @return 바쁜 계좌의 account_id
   */
  public List<Long> busy(List<Long> known) {
    return busy(known, null);
  }

  /**
   * {@link #busy(List)} 와 같고, until 이 있으면 거래 기준일이 그 날짜까지인 거래로만 센다. 백테스트는 검사하는 마지막 날을 준다. 그 뒤에 거래가
   * 몰린 계좌를 미리 바쁜 계좌로 보지 않으려는 것이다.
   *
   * @param until 이 날짜(YYYY-MM-DD)까지의 거래로 센다. null 이면 원장 전체
   */
  public List<Long> busy(List<Long> known, String until) {
    jdbc.execute("create temp table rule_busy(account_id bigint primary key) on commit drop");
    if (busyMax == 0) return List.of();
    if (known != null) {
      for (Long account : known) jdbc.update("insert into rule_busy values(?)", account);
      return known;
    }
    // 날짜는 거래 기준일(business_date) 대신 거래 시각으로 건다. 적재가 "거래 시각의 날짜(Asia/Seoul) = 거래 기준일"이 아닌 줄을 거절하므로
    // 둘은 같고, business_date 는 인덱스에 없어 쓰면 표를 읽게 된다.
    String upTo =
        until == null
            ? ""
            : " and t.occurred_at < (?::date + 1)::timestamp at time zone 'Asia/Seoul'";
    var args = new ArrayList<Object>();
    if (until != null) args.addAll(List.of(until, until, until));
    args.add(busyMax);
    // ① 후보. 저장해 둔 것을 쓰고, 원장이나 기준이 바뀌었으면 여기서 다시 센다. side 0 은 보낸 쪽, 1 은 받은 쪽이다.
    candidates();
    jdbc.execute(
        "create temp table rule_busy_side on commit drop as select side, account_id from rules.busy_candidates");
    jdbc.execute("analyze rule_busy_side");
    // ② 분마다 건수를 먼저 세고(행 수가 줄어든다) 그 합을 구간으로 더한다. 구간은 그 분을 포함해 busyWindowMinutes 분이다.
    jdbc.update(
        """
        insert into rule_busy
        select distinct account_id from (
          select account_id,
                 sum(n) over (partition by account_id, side order by at
                              range between interval '%1$d minutes' preceding and current row) as total
          from (
            select b.account_id, 0 as side, date_trunc('minute', t.occurred_at) as at, count(*) as n
            from rule_busy_side b join ledger.transactions t on t.from_account_id = b.account_id
            where b.side = 0 and t.from_account_id <> t.to_account_id%2$s
            group by b.account_id, date_trunc('minute', t.occurred_at)
            union all
            select account_id, 1, at, sum(n) from (
              select b.account_id, date_trunc('minute', t.occurred_at) as at, count(*) as n
              from rule_busy_side b join ledger.transactions t on t.to_account_id = b.account_id
              where b.side = 1%2$s
              group by b.account_id, date_trunc('minute', t.occurred_at)
              union all
              select b.account_id, date_trunc('minute', t.occurred_at), -count(*)
              from rule_busy_side b join ledger.transactions t
                on t.from_account_id = b.account_id and t.to_account_id = b.account_id
              where b.side = 1%2$s
              group by b.account_id, date_trunc('minute', t.occurred_at)
            ) received
            group by account_id, at having sum(n) > 0
          ) per_minute
        ) windowed
        where total > ?
        """
            .formatted(busyWindowMinutes - 1, upTo),
        args.toArray());
    return jdbc.queryForList("select account_id from rule_busy order by account_id", Long.class);
  }

  /**
   * 세는 거래를 통과한 거래를 rule_ftx 에 담는다. 검사 날짜 [from, to] 의 거래와, 그 첫 거래에서 기간만큼 돌아본 거래까지 읽는다. 시각은 분으로 자른다
   * (원장이 초 단위 시각도 받는다). clean 은 양쪽 계좌가 모두 바쁜 계좌가 아닌 거래다(2홉형 · 경로형은 이 거래만 본다).
   */
  public void filtered(Map<String, Object> definition, String from, String to) {
    var filter = RuleCompiler.filter(definition);
    // 검사 날짜의 첫 · 마지막 거래 시각을 먼저 구해 값으로 넘긴다. 날짜는 거래 기준일 대신 거래 시각으로 건다(바쁜 계좌와 같은 까닭: 적재가 둘이 다른 줄을
    // 거절하고, 거래 시각은 인덱스에 있다). 거래 기준일로 찾으면 시각순 인덱스를 앞에서부터 훑으며 줄마다 표를 연다.
    var bounds =
        jdbc.queryForMap(
            """
            select min(occurred_at)::text as lo, max(occurred_at)::text as hi
            from ledger.transactions
            where occurred_at >= ?::date::timestamp at time zone 'Asia/Seoul'
              and occurred_at < (?::date + 1)::timestamp at time zone 'Asia/Seoul'
            """,
            from,
            to);
    var args = new ArrayList<Object>();
    args.add(bounds.get("lo"));
    args.add(windowMinutes(definition));
    args.add(bounds.get("hi"));
    args.addAll(filter.args());
    jdbc.execute("drop table if exists rule_ftx");
    jdbc.update(
        """
        create temp table rule_ftx on commit drop as
        select t.tx_id, date_trunc('minute', t.occurred_at) as at, t.business_date,
               t.from_account_id, t.to_account_id, t.amount_usd,
               not exists (select 1 from rule_busy x
                           where x.account_id in (t.from_account_id, t.to_account_id)) as clean
        from ledger.transactions t%s
        where t.from_account_id <> t.to_account_id
          and t.occurred_at >= ?::timestamptz - make_interval(mins => ?) - interval '1 minute'
          and t.occurred_at < ?::timestamptz + interval '1 minute'
          and %s
        """
            .formatted(
                RuleCompiler.usesPairFirst(filter) ? RuleCompiler.PAIR_FIRST : "", filter.text()),
        args.toArray());
    jdbc.execute("create index on rule_ftx(from_account_id, at)");
    jdbc.execute("create index on rule_ftx(to_account_id, at)");
    jdbc.execute("analyze rule_ftx");
  }

  // 돌아보는 기간. 기간이 없는 템플릿(LARGE_TX)은 0 이다
  private static int windowMinutes(Map<String, Object> definition) {
    return definition.get("windowMinutes") instanceof Number minutes ? minutes.intValue() : 0;
  }

  /**
   * 적중을 rule_result 에 채우고(앞의 결과는 지운다) 요약을 돌려준다.
   *
   * @return subjects(적중 대상 수), hitDays(대상 × 날짜 수), evidenceTx(근거 거래 수), alertOverlap(근거 거래가 이미 있는
   *     Alert 와 겹치는 대상 수), expectedNewAlerts(어느 Alert 와도 안 겹치고 근거 거래가 2건 이상인 대상 수. 추정값), chunked(근거
   *     거래가 32건을 넘는 대상 수)
   */
  public Map<String, Object> run(Map<String, Object> definition, String from, String to) {
    return run(definition, from, to, false);
  }

  /**
   * 검사 날짜를 좁혀서 볼 날짜를 정한다. [from, to] 가운데 이 날짜들만 검사 시점으로 삼는다. {@link #run(Map, String, String,
   * boolean)} 과 {@link #triggers} · {@link #skippedBusySubjects(Map, String, String, boolean)} 에
   * listedDays = true 를 줄 때 쓰인다.
   */
  public void days(List<String> days) {
    jdbc.execute("drop table if exists rule_days");
    jdbc.execute("create temp table rule_days(business_date date primary key) on commit drop");
    for (String day : days)
      jdbc.update("insert into rule_days values(?::date) on conflict do nothing", day);
  }

  /**
   * 검사 시점의 수. 같은 대상 계좌의 같은 분은 한 번이고, 바쁜 계좌는 세지 않는다. SAME_AMOUNT 는 같은 분이어도 금액이 다르면 따로 센다. 대상이 거래인
   * 템플릿(LARGE_TX)은 세는 거래를 통과한 거래 수다.
   */
  public long triggers(Map<String, Object> definition, String from, String to, boolean listedDays) {
    String days = listedDays ? RuleCompiler.LISTED_DAYS : "";
    if (subjectIsTransaction(definition))
      return number(
          jdbc.queryForObject(
              "select count(*) from rule_ftx f where f.business_date between ?::date and ?::date"
                  + days,
              Long.class,
              from,
              to));
    String subject = subjectColumn(definition);
    return number(
        jdbc.queryForObject(
            """
            select count(*) from (
              select distinct f.%1$s, f.at%3$s from rule_ftx f
              where f.business_date between ?::date and ?::date%2$s
                and not exists (select 1 from rule_busy b where b.account_id = f.%1$s)) t
            """
                .formatted(
                    subject,
                    days,
                    "SAME_AMOUNT".equals(definition.get("template")) ? ", f.amount_usd" : ""),
            Long.class,
            from,
            to));
  }

  /** {@link #run(Map, String, String)} 과 같고, listedDays 가 true 면 {@link #days} 로 정한 날짜만 검사한다. */
  public Map<String, Object> run(
      Map<String, Object> definition, String from, String to, boolean listedDays) {
    return run(definition, from, to, listedDays, false);
  }

  /**
   * 조건값만 바꿔 다시 돌린다. 세는 거래 · 기간 · 날짜가 앞의 {@link #run} 과 같고 값 하나만 다를 때 쓴다. 경로형은 앞에서 만든 길(rule_walk)을
   * 다시 쓰므로 길을 한 번만 만든다. 2홉형은 앞에서 만든 거래 쌍(rule_edge)을 다시 쓰고, 값에 따라 달라지는 rule_hop · rule_leg 만 다시
   * 만든다.
   */
  public Map<String, Object> rerun(Map<String, Object> definition, String from, String to) {
    return run(definition, from, to, false, true);
  }

  private Map<String, Object> run(
      Map<String, Object> definition,
      String from,
      String to,
      boolean listedDays,
      boolean sameWalks) {
    if (RuleCompiler.path(definition.get("template")) && !sameWalks) {
      if (RuleCompiler.cycle(definition.get("template"))) core();
      var walks = RuleCompiler.walks(definition, from, to, listedDays);
      jdbc.execute("drop table if exists rule_walk");
      jdbc.update(walks.text(), walks.args().toArray());
      jdbc.execute("analyze rule_walk");
    }
    if (RuleCompiler.twoHop(definition.get("template"))) {
      // 이을 거래를 먼저 추린다. 거래 쌍(rule_edge)은 세는 거래만 따르므로 값만 바꿔 다시 돌릴 때는 그대로 쓴다.
      if (!sameWalks) {
        jdbc.execute("drop table if exists rule_edge");
        jdbc.execute(RuleCompiler.EDGES);
        jdbc.execute("analyze rule_edge");
      }
      var hops = RuleCompiler.hops(definition);
      jdbc.execute("drop table if exists rule_hop");
      jdbc.update(hops.text(), hops.args().toArray());
      jdbc.execute("analyze rule_hop");
      var legs = RuleCompiler.legs(definition);
      jdbc.execute("drop table if exists rule_leg");
      jdbc.update(legs.text(), legs.args().toArray());
      jdbc.execute("analyze rule_leg");
    }
    var sql = RuleCompiler.evaluate(definition, from, to, listedDays);
    jdbc.execute("truncate rule_result");
    jdbc.update(sql.text(), sql.args().toArray());
    jdbc.execute("analyze rule_result");
    var row =
        jdbc.queryForMap(
            """
            with subject as (
              select subject_id, array_agg(distinct x) as txs
              from rule_result cross join lateral unnest(tx_ids) x group by subject_id
            ), flagged as (
              select cardinality(s.txs) as n,
                     exists (select 1 from review.alert_transactions at
                             join review.alerts a on a.alert_id = at.alert_id
                              and a.published_version = at.version and a.merged_into_alert_id is null
                             where at.tx_id = any(s.txs)) as linked
              from subject s
            )
            select count(*) as subjects,
                   count(*) filter (where linked) as alert_overlap,
                   count(*) filter (where not linked and n >= 2) as expected_new_alerts,
                   count(*) filter (where n > 32) as chunked,
                   (select count(*) from rule_result) as hit_days,
                   (select count(distinct x) from rule_result cross join lateral unnest(tx_ids) x) as evidence_tx
            from flagged
            """);
    var summary = new LinkedHashMap<String, Object>();
    summary.put("subjects", number(row.get("subjects")));
    summary.put("hitDays", number(row.get("hit_days")));
    summary.put("evidenceTx", number(row.get("evidence_tx")));
    summary.put("alertOverlap", number(row.get("alert_overlap")));
    summary.put("expectedNewAlerts", number(row.get("expected_new_alerts")));
    summary.put("chunked", number(row.get("chunked")));
    return summary;
  }

  // CYCLE 의 길을 만들기 전에, 순환에 들 수 있는 거래만 rule_core 에 추려 둔다. 세는 거래를 그대로 따라가면 실제 원장에서 쿼리 한도를 넘는다
  private void core() {
    jdbc.execute("drop table if exists rule_edge");
    jdbc.execute(RuleCompiler.EDGES);
    // 걷어내기는 표 전체를 서로 견주는 일이다. 견줄 표가 메모리에 들어가야 한 번에 몇 초로 끝난다
    jdbc.execute("set local work_mem = '256MB'");
    for (int round = 0; round < PEEL_ROUNDS; round++)
      if (jdbc.update(RuleCompiler.PEEL) == 0) break;
    jdbc.execute("set local work_mem to default");
    jdbc.execute("analyze rule_edge");
    jdbc.execute("drop table if exists rule_core");
    jdbc.execute(RuleCompiler.CORE);
    jdbc.execute(RuleCompiler.CORE_INDEX);
    jdbc.execute("analyze rule_core");
  }

  /** 검사 날짜에 거래가 있었는데 바쁜 계좌라서 평가하지 않은 대상 계좌 수. */
  public long skippedBusySubjects(Map<String, Object> definition, String from, String to) {
    return skippedBusySubjects(definition, from, to, false);
  }

  public long skippedBusySubjects(
      Map<String, Object> definition, String from, String to, boolean listedDays) {
    // 거래가 대상이면 계좌를 돌아보지 않으므로 바쁜 계좌를 빼지 않는다
    if (subjectIsTransaction(definition)) return 0;
    String subject = subjectColumn(definition);
    return number(
        jdbc.queryForObject(
            "select count(distinct f.%1$s) from rule_ftx f join rule_busy b on b.account_id = f.%1$s where f.business_date between ?::date and ?::date%2$s"
                .formatted(subject, listedDays ? RuleCompiler.LISTED_DAYS : ""),
            Long.class,
            from,
            to));
  }

  // 대상 계좌가 거래의 어느 쪽인가
  private static String subjectColumn(Map<String, Object> definition) {
    return RuleCompiler.subjectReceives(definition) ? "to_account_id" : "from_account_id";
  }

  private static boolean subjectIsTransaction(Map<String, Object> definition) {
    return "TX".equals(RuleCompiler.subjectType(definition.get("template")));
  }

  private static long number(Object value) {
    return value == null ? 0 : ((Number) value).longValue();
  }
}
