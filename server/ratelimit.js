// 토큰 버킷 요청 제한 (TRD §6.7). 키별 버킷: capacity개, windowMs마다 capacity만큼 선형 보충.
export function createRateLimiter({ clock, maxKeys = 50_000 } = {}) {
  const buckets = new Map();
  const rules = new Map();

  function define(name, { capacity, windowMs }) {
    rules.set(name, { capacity, windowMs, ratePerMs: capacity / windowMs });
  }

  /** 허용되면 {ok:true}, 아니면 {ok:false, retryAfterSec}. */
  function take(name, key, cost = 1) {
    const rule = rules.get(name);
    if (!rule) throw new Error('unknown rate rule ' + name);
    const now = clock.now();
    const k = name + '|' + key;
    let b = buckets.get(k);
    if (!b) {
      if (buckets.size >= maxKeys) prune(now);
      b = { tokens: rule.capacity, at: now };
      buckets.set(k, b);
    } else {
      const elapsed = Math.max(0, now - b.at);
      b.tokens = Math.min(rule.capacity, b.tokens + elapsed * rule.ratePerMs);
      b.at = now;
    }
    if (b.tokens >= cost) {
      b.tokens -= cost;
      return { ok: true };
    }
    const retryAfterSec = Math.max(1, Math.ceil((cost - b.tokens) / rule.ratePerMs / 1000));
    return { ok: false, retryAfterSec };
  }

  function prune(now) {
    for (const [k, b] of buckets) {
      const rule = rules.get(k.slice(0, k.indexOf('|')));
      if (!rule || now - b.at >= rule.windowMs) buckets.delete(k);
    }
    // 그래도 가득 차면 가장 오래된 절반 제거
    if (buckets.size >= maxKeys) {
      let n = Math.floor(buckets.size / 2);
      for (const k of buckets.keys()) {
        if (n-- <= 0) break;
        buckets.delete(k);
      }
    }
  }

  return { define, take, size: () => buckets.size };
}

export function createAppRateLimiter(clock, limits) {
  const rl = createRateLimiter({ clock });
  rl.define('login', { capacity: limits.loginPerMin, windowMs: 60_000 });
  rl.define('join', { capacity: limits.joinPerMin, windowMs: 60_000 });
  // 코드 확인(GET /api/join/:code)은 열거 방지용으로 별도 버킷(참가 한도의 3배)
  rl.define('joinCheck', { capacity: limits.joinPerMin * 3, windowMs: 60_000 });
  rl.define('answer', { capacity: limits.answerPerSec, windowMs: 1_000 });
  return rl;
}
