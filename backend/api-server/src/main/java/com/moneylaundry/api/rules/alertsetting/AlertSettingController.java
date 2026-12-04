package com.moneylaundry.api.rules.alertsetting;

import com.moneylaundry.api.review.ReviewService;
import java.security.Principal;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

/** 룰 엔진 화면의 Alert 생성 설정: 조회, 저장 전 검증, 초안 저장 · 삭제 · 적용. */
@RestController
@RequestMapping("/api/v1/alert-settings")
public class AlertSettingController {
  private final AlertSettingService settings;
  private final ReviewService reviews;

  public AlertSettingController(AlertSettingService settings, ReviewService reviews) {
    this.settings = settings;
    this.reviews = reviews;
  }

  private boolean admin(long user) {
    return "ADMIN".equals(reviews.actor(user).get("role"));
  }

  @GetMapping
  public Object view(Principal principal) {
    long user = reviews.userId(principal);
    return settings.view(admin(user));
  }

  @PostMapping("/validate")
  public Object validate(Principal principal, @RequestBody AlertSettingService.Input input) {
    reviews.actor(reviews.userId(principal));
    return settings.validate(input);
  }

  @PutMapping("/draft")
  public Object saveDraft(Principal principal, @RequestBody AlertSettingService.Input input) {
    long user = reviews.userId(principal);
    return settings.saveDraft(user, admin(user), input);
  }

  @DeleteMapping("/draft")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  public void deleteDraft(Principal principal) {
    settings.deleteDraft(admin(reviews.userId(principal)));
  }

  @PostMapping("/draft/apply")
  public Object applyDraft(Principal principal, @RequestBody AlertSettingService.ApplyInput input) {
    long user = reviews.userId(principal);
    return settings.applyDraft(user, admin(user), input);
  }
}
