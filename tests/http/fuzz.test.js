// API 이상 입력 시험(퍼즈): 모든 API에 잘못된 형식·크기·타입·토큰·경로값을 고정 시드로 수천 번 보낸다.
// 기대: 5xx 0건, 모든 응답이 JSON { error: { code, message } } 또는 정상 JSON, 서버는 계속 정상 응답.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const WEIRD = [
  null, true, false, 0, -1, 1e308, Number.MAX_SAFE_INTEGER, NaN, '', ' ', '0', 'null', '[]', '{}',
  'A'.repeat(5000), '😀'.repeat(200), '\u0000\u0001', '<script>alert(1)</script>', "' OR 1=1 --", '../../etc/passwd',
  '%00', '__proto__', 'constructor', [], [1, 2, 3], {}, { __proto__: { polluted: true } }, { a: { b: { c: { d: {} } } } },
];

test('퍼즈: 모든 API에 이상 입력 3,000건 → 5xx 0, 형식 있는 오류, 프로토타입 오염 없음, 서버 정상', async () => {
  const h = await startApp();
  try {
    const rand = rng(20270102);
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 15 });
    const p = (await h.join(s.joinCode, { showAlias: true })).json;
    const tokens = [undefined, tt, p.playerToken, s.projectorToken, 'garbage', `${tt}x`, 'Bearer', 'a.b.c.d.e.f', 'x'.repeat(3000)]; // 헤더에 못 넣는 문자(NUL)는 fetch가 먼저 거부하므로 제외
    const ids = [s.sessionId, 'r_x', '..', '%2e%2e', 'A'.repeat(40), "'", '😀', 's_'];
    const routes = [
      ['POST', () => '/api/teacher/login'], ['POST', () => '/api/admin/login'], ['GET', () => '/api/admin/content'],
      ['POST', () => '/api/sessions'], ['GET', () => `/api/sessions/${pick(ids)}`], ['PATCH', () => `/api/sessions/${pick(ids)}/settings`],
      ['POST', () => `/api/sessions/${pick(ids)}/rounds`], ['POST', () => `/api/sessions/${pick(ids)}/rounds/${pick(ids)}/${pick(['start', 'close', 'reveal', 'cancel'])}`],
      ['POST', () => `/api/sessions/${pick(ids)}/practice`], ['POST', () => `/api/sessions/${pick(ids.slice(1))}/end`], // 진짜 세션은 끝내지 않아야 뒤 요청들이 인증 뒤 검증까지 닿는다
      ['GET', () => `/api/sessions/${pick(ids)}/export.csv`], ['GET', () => `/api/sessions/${pick(ids)}/qr.svg`],
      ['GET', () => `/api/join/${encodeURIComponent(String(pick(WEIRD)).slice(0, 30))}`], ['POST', () => '/api/join'],
      ['GET', () => `/api/play/state?wait=${pick(['1', '0', 'x'])}&since=${encodeURIComponent(String(pick(WEIRD)).slice(0, 20))}`],
      ['POST', () => '/api/play/answer'], ['GET', () => `/api/play/result?roundId=${encodeURIComponent(String(pick(WEIRD)).slice(0, 20))}`],
      ['POST', () => '/api/play/consent'], ['POST', () => '/api/play/practice-answer'], ['GET', () => '/api/projector/state'],
      ['GET', () => `/api/practice/deck?mode=${encodeURIComponent(String(pick(WEIRD)).slice(0, 20))}&principleIds=${encodeURIComponent(String(pick(WEIRD)).slice(0, 50))}`],
      ['POST', () => '/api/practice/check'],
    ];
    const keys = ['key', 'settings', 'mode', 'durationSec', 'filters', 'joinCode', 'alias', 'showAlias', 'roundId', 'questionId', 'optionId', 'idempotencyKey', 'on', 'reason', 'deckId', '__proto__', 'constructor'];
    const bodyOf = () => {
      const r = rand();
      if (r < 0.1) return 'not json {';
      if (r < 0.15) return JSON.stringify(pick(WEIRD));
      if (r < 0.2) return 'x'.repeat(9000); // 8KB 초과
      const o = {};
      const n = Math.floor(rand() * 5);
      for (let i = 0; i < n; i++) o[pick(keys)] = pick(WEIRD);
      if (rand() < 0.3) o.settings = { mode: pick(WEIRD), durationSec: pick(WEIRD), filters: pick(WEIRD), minGroupSize: pick(WEIRD) };
      return JSON.stringify(o);
    };
    const counts = {};
    const bad = [];
    for (let i = 0; i < 3000; i++) {
      const [method, path] = pick(routes);
      const url = path();
      // 인증을 통과한 뒤의 입력 검증까지 닿도록 70%는 유효한 토큰(강사·참가자·프로젝터)을 쓴다
      const token = rand() < 0.7 ? pick([tt, p.playerToken, s.projectorToken]) : pick(tokens);
      const headers = { 'Content-Type': pick(['application/json', 'text/plain', 'application/x-www-form-urlencoded']) };
      if (token) headers.Authorization = `Bearer ${token}`;
      let res;
      try {
        res = await fetch(h.base + url, { method, headers, body: method === 'GET' ? undefined : bodyOf(), signal: AbortSignal.timeout(5000) });
      } catch (e) {
        bad.push(`${method} ${url} network ${e.name}`);
        continue;
      }
      const text = await res.text();
      counts[res.status] = (counts[res.status] || 0) + 1;
      const disabled = res.status === 503 && /_DISABLED"/.test(text); // 꺼진 기능(키 미설정)은 의도된 503
      if (res.status >= 500 && !disabled) bad.push(`${method} ${url} ${res.status} ${text.slice(0, 120)}`);
      if (res.status >= 400 && !url.endsWith('.csv') && !url.endsWith('.svg')) {
        let j = null;
        try {
          j = JSON.parse(text);
        } catch {}
        if (!j || !j.error || typeof j.error.code !== 'string') bad.push(`${method} ${url} ${res.status} 형식 없는 오류: ${text.slice(0, 80)}`);
      }
      assert.ok(res.headers.get('x-request-id'), '요청 ID 헤더');
    }
    assert.deepEqual(bad, [], bad.slice(0, 10).join('\n'));
    assert.equal({}.polluted, undefined, '프로토타입 오염');
    // 서버는 여전히 정상: 새 세션·참가(퍼즈가 강사 토큰으로 첫 세션을 종료했을 수 있음)
    const s2 = await h.newSession(await h.teacher(), { durationSec: 15 });
    const j2 = await h.join(s2.joinCode, {});
    assert.equal(j2.status, 201);
    const health = await fetch(`${h.base}/api/health`);
    assert.equal(health.status, 200);
    await health.arrayBuffer();
    console.log('fuzz status counts', JSON.stringify(counts));
  } finally {
    await h.close();
  }
});
