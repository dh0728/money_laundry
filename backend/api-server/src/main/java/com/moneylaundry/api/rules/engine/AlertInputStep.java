package com.moneylaundry.api.rules.engine;

import com.moneylaundry.api.review.ReviewJson;
import java.util.ArrayList;
import java.util.UUID;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Alert 생성 입력 고정. 분석이 ALERTS 단계에 들어와 워커를 띄우기 직전에, 워커가 읽을 것을 그 분석(run)에 적어 둔다. 워커는 rules 스키마를 읽지
 * 못하므로 값을 analysis.runs 에 복사한다.
 *
 * <ul>
 *   <li>Alert 생성 설정({@link #freeze}): 그때 적용 중인 설정. 룰 일일 실행보다 먼저 적는다
 *   <li>룰 씨앗({@link #freezeRuleSeeds}): THEN 이 "Alert 생성"인 룰의 운영 적중의 근거 거래. 룰 일일 실행이 끝난 뒤에 적는다
 * </ul>
 *
 * 둘 다 한 번 적은 분석은 다시 적지 않는다. 단계가 다시 돌거나 그 사이 설정 · 적중이 바뀌어도 그 분석은 처음 고정한 것으로 Alert 를 만든다.
 */
@Component
public class AlertInputStep {
  private static final Logger log = LoggerFactory.getLogger(AlertInputStep.class);

  /**
   * 룰 씨앗으로 볼 적중의 범위(일). 워커의 입력 창(alerts/alert_scope.py WINDOW_DAYS = 60)보다 넉넉하게 잡고, 창 밖의 거래는 워커가
   * 버린다.
   */
  static final int RECENT_DAYS = 75;

  /** 이 분석까지의 운영 적중 가운데 최근 것. 분석이 받은 날짜를 모르면(input_coverage 없음) 전부다. */
  private static final String SEEDS =
      """
      from rules.alert_seeds s
      where s.input_seq<=r.input_seq
        and s.hit_date>=coalesce(
          (select max(c.business_date) from analysis.input_coverage c where c.run_id=r.run_id),
          s.hit_date)-%d
      """
          .formatted(RECENT_DAYS);

  private final JdbcTemplate jdbc;
  private final int seedLimit;

  public AlertInputStep(
      JdbcTemplate jdbc, @Value("${app.rules.alert-seed-limit:100000}") int seedLimit) {
    this.jdbc = jdbc;
    this.seedLimit = seedLimit;
  }

  /** 이 분석에 설정이 아직 고정되지 않았으면 적용 중인 설정을 고정한다. 새 설정은 적용한 뒤 ALERTS 단계에 들어가는 분석부터 쓰인다. */
  public void freeze(UUID run) {
    jdbc.update(
        """
        update analysis.runs r
        set alert_setting_id=s.setting_id,
            alert_policy=jsonb_build_object(
              'method',s.method,'policyVersion',s.policy_version,'params',s.params)
        from rules.alert_settings s
        where s.status='ACTIVE' and r.run_id=? and r.alert_setting_id is null
        """,
        run);
  }

  /**
   * 이 분석에 룰 씨앗이 아직 고정되지 않았으면 고정한다. 씨앗은 이 분석과 그 앞 분석들이 만든 운영 적중(LIVE) 가운데 적중 당시 THEN 이 "Alert 생성"이던
   * 것의 근거 거래다. 그 뒤에 룰을 중지하거나 새 버전으로 바꿔도 이미 생긴 적중은 씨앗으로 남는다(조사 중인 Alert 가 줄어들지 않게).
   *
   * <p>룰 하나가 거래를 너무 많이 고르면 그날 Alert 생성 전체가 예산을 넘겨 실패할 수 있다. 근거 거래가 적은 버전부터 담다가 합이 seedLimit 을 넘기는
   * 버전은 이번 분석에서 씨앗으로 쓰지 않고 skippedVersionIds 에 남긴다. 그 적중은 근거로는 계속 보인다.
   */
  public void freezeRuleSeeds(UUID run) {
    var frozen =
        jdbc.queryForList(
            "select rule_seeds is not null from analysis.runs where run_id=?", Boolean.class, run);
    if (frozen.isEmpty() || frozen.getFirst()) return;
    var kept = new ArrayList<Long>();
    var skipped = new ArrayList<Long>();
    long total = 0;
    for (var row :
        jdbc.queryForList(
            "select s.version_id,count(distinct s.tx_id) as seeds from analysis.runs r,lateral (select s.* "
                + SEEDS
                + ") s where r.run_id=? group by s.version_id order by 2,1",
            run)) {
      long version = ReviewJson.number(row.get("version_id"));
      long seeds = ReviewJson.number(row.get("seeds"));
      if (total + seeds > seedLimit) {
        skipped.add(version);
      } else {
        kept.add(version);
        total += seeds;
      }
    }
    if (!skipped.isEmpty())
      log.warn(
          "Rule seeds over the limit were left out: runId={}, limit={}, skippedVersionIds={}",
          run,
          seedLimit,
          skipped);
    jdbc.update(
        "update analysis.runs r set rule_seeds=jsonb_build_object('seeds',coalesce(("
            + "select jsonb_object_agg(x.tx_id::text,x.versions) from ("
            + "select s.tx_id,jsonb_agg(distinct s.version_id order by s.version_id) as versions "
            + SEEDS
            + " and s.version_id=any(?::bigint[]) group by s.tx_id) x),'{}'::jsonb),"
            + "'skippedVersionIds',?::jsonb) where r.run_id=? and r.rule_seeds is null",
        kept.stream().map(String::valueOf).collect(Collectors.joining(",", "{", "}")),
        ReviewJson.encode(skipped),
        run);
  }
}
