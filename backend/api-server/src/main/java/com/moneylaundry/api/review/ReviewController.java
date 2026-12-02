package com.moneylaundry.api.review;

import java.security.Principal;
import java.util.List;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class ReviewController {
  private final ReviewService reviews;

  public ReviewController(ReviewService reviews) {
    this.reviews = reviews;
  }

  @GetMapping("/review/board")
  public Object board() {
    return reviews.board();
  }

  /** 화면이 자기 동작 뒤 바뀐 Alert·Episode만 다시 받는다. board와 같은 모양에 missingIds가 붙는다. */
  @GetMapping("/review/board/cases")
  public Object boardCases(@RequestParam List<Long> ids) {
    return reviews.boardCases(ids);
  }

  /** board에 보이는 값의 표식. 화면은 이것만 자주 묻고 바뀌었을 때만 board를 받는다. */
  @GetMapping("/review/board/version")
  public Object boardVersion() {
    return reviews.boardVersion();
  }

  @PostMapping("/review/cases/{id}/read")
  public Object read(@PathVariable long id, Principal principal) {
    return reviews.read(id, reviews.userId(principal));
  }

  @PostMapping("/review/cases/{id}/start")
  public Object start(@PathVariable long id, Principal principal) {
    return reviews.start(id, reviews.userId(principal));
  }

  @PostMapping("/review/cases/{id}/judgment")
  public Object judge(
      @PathVariable long id, Principal principal, @RequestBody ReviewService.Judgment input) {
    return reviews.judge(id, reviews.userId(principal), input);
  }

  @PostMapping("/review/cases/{id}/transaction-edits")
  public Object editTransactions(
      @PathVariable long id,
      Principal principal,
      @RequestBody ReviewService.TransactionEdit input) {
    return reviews.editTransactions(id, reviews.userId(principal), input);
  }

  @PostMapping("/review/episodes")
  public Object createEpisode(Principal principal, @RequestBody ReviewService.EpisodeChange input) {
    return reviews.linkAlerts(null, reviews.userId(principal), input);
  }

  @PostMapping("/review/episodes/{id}/alerts")
  public Object addToEpisode(
      @PathVariable long id, Principal principal, @RequestBody ReviewService.EpisodeChange input) {
    return reviews.linkAlerts(id, reviews.userId(principal), input);
  }

  @PostMapping("/review/episodes/{id}/unlink")
  public Object unlink(
      @PathVariable long id, Principal principal, @RequestBody ReviewService.EpisodeChange input) {
    return reviews.unlinkAlerts(id, reviews.userId(principal), input);
  }
}
