package com.moneylaundry.api.rules.engine;

import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Alert 생성 입력 고정. 분석이 ALERTS 단계에 들어와 워커를 띄우기 직전에, 그때 적용 중인 Alert 생성 설정을 그 분석(run)에 적어 둔다.
 *
 * <ul>
 *   <li>한 번 적은 분석은 다시 적지 않는다. 단계가 다시 돌거나 그 사이 설정이 바뀌어도 그 분석은 처음 고정한 설정으로 Alert 를 만든다
 *   <li>워커는 rules 스키마를 읽지 못하므로 값을 analysis.runs.alert_policy 에 복사한다({ method, policyVersion, params
 *       })
 *   <li>새 설정은 적용한 뒤 ALERTS 단계에 들어가는 분석부터 쓰인다
 * </ul>
 */
@Component
public class AlertInputStep {
  private final JdbcTemplate jdbc;

  public AlertInputStep(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  /** 이 분석에 설정이 아직 고정되지 않았으면 적용 중인 설정을 고정한다. */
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
}
