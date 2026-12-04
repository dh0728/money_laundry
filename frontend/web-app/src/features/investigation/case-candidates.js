// 연관 후보 수. 목록 카드·표·정렬이 읽는다. 다른 모듈을 불러오지 않아 데이터 변환 코드 어디서든 쓸 수 있다.

/**
 * 업무마다 연관 후보가 몇 건인지 센다(업무 코드 → 건수).
 * 관련 탭의 후보 목록과 같은 규칙이다: 거래나 계좌를 하나라도 함께 쓰는 다른 업무가 후보고, Episode의 후보는 Alert만이다.
 * 거래를 함께 쓰면 그 거래의 계좌도 함께 쓰므로 계좌만 견주면 된다. 계좌별로 그 계좌를 쓰는 업무를 모아 두고 한 번씩만 센다.
 */
export function caseCandidateCounts(cases) {
  const accounts = cases.map(row => new Set((row.related ?? [])
    .flatMap(record => [record.from?.code, record.to?.code]).filter(code => code != null)));
  const holders = new Map();
  accounts.forEach((codes, index) => {
    for (const code of codes) {
      if (!holders.has(code)) holders.set(code, []);
      holders.get(code).push(index);
    }
  });
  // counted[other]에 지금 세는 업무의 번호를 적어, 계좌 여러 개로 이어진 업무를 한 번만 센다.
  const counted = new Int32Array(cases.length).fill(-1);
  const others = cases.length - 1;
  const countFor = (row, index) => {
    let seen = 0;
    let count = 0;
    for (const code of accounts[index]) for (const other of holders.get(code)) {
      if (other === index || counted[other] === index) continue;
      counted[other] = index;
      seen += 1;
      if (row.kind !== 'Episode' || cases[other].kind === 'Alert') count += 1;
      // 다른 업무와 모두 이어졌으면 남은 계좌는 보지 않는다(여러 업무가 함께 쓰는 계좌가 많을 때 오래 걸리지 않게).
      if (seen === others) return count;
    }
    return count;
  };
  return new Map(cases.map((row, index) => [row.code, countFor(row, index)]));
}

/** 한 업무의 연관 후보 목록. caseCandidateCounts와 같은 규칙으로 고르므로 건수가 서로 같다. */
export function caseCandidates(active, cases) {
  const accounts = new Set((active.related ?? [])
    .flatMap(record => [record.from?.code, record.to?.code]).filter(code => code != null));
  return cases.filter(row => row.code !== active.code && (active.kind !== 'Episode' || row.kind === 'Alert')
    && (row.related ?? []).some(record => accounts.has(record.from?.code) || accounts.has(record.to?.code)));
}

/** 업무 행에 연관 후보 수(candidateCount)를 적는다. 받아 둔 건수(counts)가 있으면 다시 세지 않는다. */
export function applyCandidateCounts(cases, counts = caseCandidateCounts(cases)) {
  for (const row of cases) row.candidateCount = counts.get(row.code) ?? 0;
  return counts;
}
