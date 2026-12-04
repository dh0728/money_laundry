package com.moneylaundry.api.dashboard;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.moneylaundry.api.common.BusinessTime;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

class DashboardDistributionTests {
  @Test
  void binary_card_counts_model_verdicts_and_types_come_from_alerts_in_the_same_period() {
    var jdbc = mock(JdbcTemplate.class);
    List<Map<String, Object>> counts =
        List.of(
            Map.of("suspicious", true, "count", 5L),
            Map.of("suspicious", false, "count", 7L),
            Map.of("suspicious", true, "count", 3L));
    List<Map<String, Object>> types =
        List.of(Map.of("type", "CYCLE", "count", 4L), Map.of("type", "FAN_OUT", "count", 1L));
    when(jdbc.queryForList(anyString(), any(Timestamp.class), any(Timestamp.class)))
        .thenAnswer(
            call -> call.<String>getArgument(0).contains("dashboard_case_counts") ? types : counts);
    var result =
        new DashboardQueries(jdbc, null)
            .modelDistribution(LocalDate.parse("2023-09-01"), LocalDate.parse("2023-09-02"));
    assertThat(result.get("agreements"))
        .isEqualTo(
            List.of(
                Map.of("agreement", "NORMAL", "count", 7L),
                Map.of("agreement", "SUSPICIOUS", "count", 8L)));
    assertThat(result.get("types")).isEqualTo(types);
    var from =
        Timestamp.from(LocalDate.parse("2023-09-01").atStartOfDay(BusinessTime.KST).toInstant());
    var to =
        Timestamp.from(LocalDate.parse("2023-09-03").atStartOfDay(BusinessTime.KST).toInstant());
    verify(jdbc).queryForList(contains("dashboard_model_counts"), eq(from), eq(to));
    verify(jdbc).queryForList(contains("kind='ALERT'"), eq(from), eq(to));
    verifyNoMoreInteractions(jdbc);
  }
}
