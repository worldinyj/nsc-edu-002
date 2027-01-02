import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startApp, ROOT, SYNTHETIC_DIR, createManualClock } from './helpers.js';

test('보안 헤더: CSP(frame-ancestors 설정값), nosniff, no-referrer; X-Frame-Options 없음', async () => {
  const h = await startApp({ frameAncestors: "'self' https://aistudio.google.com" });
  try {
    for (const p of ['/healthz', '/api/health', '/', '/api/nope', '/play.html']) {
      const r = await h.api('GET', p, { raw: true });
      const csp = r.headers.get('content-security-policy');
      assert.ok(csp, p);
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /frame-ancestors 'self' https:\/\/aistudio\.google\.com/);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(r.headers.get('x-frame-options'), null);
      await r.arrayBuffer();
    }
  } finally {
    await h.close();
  }
  const d = await startApp();
  try {
    const r = await d.api('GET', '/healthz');
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'self'$/);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.storage, 'memory');
    assert.ok(r.json.contentVersion);
    assert.match(r.json.contentLabel, /합성/);
  } finally {
    await d.close();
  }
});

test('정적 파일: 콘텐츠 형식, / → index.html, /j/:code → 302, 경로 이탈 차단', async () => {
  const h = await startApp();
  try {
    let r = await h.api('GET', '/', { raw: true });
    const hasIndex = fs.existsSync(path.join(ROOT, 'public', 'index.html'));
    if (hasIndex) {
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type'), /^text\/html/);
    }
    await r.arrayBuffer();
    for (const f of listFiles(path.join(ROOT, 'public'))) {
      const rel = '/' + path.relative(path.join(ROOT, 'public'), f).split(path.sep).join('/');
      if (rel.split('/').some((x) => x.startsWith('.'))) continue;
      r = await h.api('GET', rel, { raw: true });
      assert.equal(r.status, 200, rel);
      const ext = path.extname(rel);
      const want = { '.html': /^text\/html/, '.js': /^text\/javascript/, '.css': /^text\/css/, '.svg': /^image\/svg\+xml/, '.json': /^application\/json/ }[ext];
      if (want) assert.match(r.headers.get('content-type'), want, rel);
      await r.arrayBuffer();
    }
    r = await h.api('GET', '/j/abc234', { raw: true });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/play.html?c=ABC234');
    r = await h.api('GET', '/j/%3Cscript%3E', { raw: true });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/play.html');
    for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/js/../../server/app.js', '/.env', '/%00']) {
      r = await h.api('GET', p, { raw: true });
      assert.ok([400, 404].includes(r.status), `${p} → ${r.status}`);
      await r.arrayBuffer();
    }
    r = await h.api('GET', '/j/%E0%A4%A', { raw: true });
    assert.equal(r.status, 302);
    await r.arrayBuffer();
    r = await h.api('GET', '/api/join/%E0%A4%A', { raw: true });
    assert.equal(r.status, 404);
    await r.arrayBuffer();
    r = await h.api('POST', '/index.html', { raw: true });
    assert.equal(r.status, 405);
    await r.arrayBuffer();
  } finally {
    await h.close();
  }
});

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

test('public/ 정적 파일에 정답·해설·콘텐츠 원문이 없다', () => {
  const files = listFiles(path.join(ROOT, 'public'));
  const fw = JSON.parse(fs.readFileSync(path.join(SYNTHETIC_DIR, 'framework.json'), 'utf8'));
  const rq = JSON.parse(fs.readFileSync(path.join(SYNTHETIC_DIR, 'role_questions.json'), 'utf8'));
  const needles = [];
  for (const p of fw.principles) for (const a of p.attributes) needles.push(a.definition);
  for (const q of rq.questions) needles.push(q.explanation, q.prompt);
  const bad = [];
  for (const f of files) {
    const base = path.basename(f);
    if (['framework.json', 'role_questions.json'].includes(base)) bad.push(`${f}: 콘텐츠 파일`);
    if (!/\.(html|js|mjs|css|json|svg|txt|webmanifest)$/.test(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    if (/"answerOptionId"\s*:\s*"|"answerPrincipleId"\s*:\s*"/.test(text)) bad.push(`${path.relative(ROOT, f)}: 정답 필드 값`);
    for (const n of needles) if (n && n.length >= 8 && text.includes(n)) bad.push(`${path.relative(ROOT, f)}: 콘텐츠 문구 포함`);
  }
  assert.deepEqual(bad, []);
});

test('요청 본문 8KB 제한, JSON 오류, 알 수 없는 API는 한국어 JSON 오류', async () => {
  const h = await startApp();
  try {
    let r = await h.api('POST', '/api/join', { body: JSON.stringify({ joinCode: 'ABCDEF', alias: 'x'.repeat(9000) }) });
    assert.equal(r.status, 413);
    assert.equal(r.json.error.code, 'BODY_TOO_LARGE');
    r = await h.api('POST', '/api/join', { body: '{not json' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'BAD_JSON');
    r = await h.api('POST', '/api/join', { body: '[1,2]' });
    assert.equal(r.status, 400);
    r = await h.api('GET', '/api/nothing');
    assert.equal(r.status, 404);
    assert.match(r.json.error.message, /[가-힣]/);
    r = await h.api('DELETE', '/api/join');
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  } finally {
    await h.close();
  }
});

test('QR SVG: 강사·프로젝터(헤더 또는 ?t=), joinUrl은 PUBLIC_ORIGIN 기준', async () => {
  const h = await startApp({ publicOrigin: 'https://blitz.example.org' });
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt);
    assert.equal(s.joinUrl, `https://blitz.example.org/j/${s.joinCode}`);
    let r = await h.api('GET', `/api/sessions/${s.sessionId}/qr.svg`, { token: tt });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^image\/svg\+xml/);
    assert.match(r.text, /^<svg/);
    r = await h.api('GET', `/api/sessions/${s.sessionId}/qr.svg?t=${encodeURIComponent(s.projectorToken)}`);
    assert.equal(r.status, 200);
    r = await h.api('GET', `/api/sessions/${s.sessionId}/qr.svg`);
    assert.equal(r.status, 401);
    const pj = await h.api('GET', '/api/projector/state', { token: s.projectorToken });
    assert.equal(pj.json.joinUrl, s.joinUrl);
    assert.equal(pj.json.joinCode, s.joinCode);
  } finally {
    await h.close();
  }
});

test('롱폴: 버전이 같으면 대기하다 변경 시 즉시 응답, 다르면 즉시, 시간 초과 시 그대로', async () => {
  const h = await startApp({ longPollMs: 400 });
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt);
    const p = (await h.join(s.joinCode)).json;
    const v = (await h.api('GET', `/api/sessions/${s.sessionId}`, { token: tt })).json.version;
    // 다르면 즉시
    let t0 = Date.now();
    let r = await h.api('GET', `/api/play/state?wait=1&since=${v - 1}`, { token: p.playerToken });
    assert.equal(r.json.version, v);
    assert.ok(Date.now() - t0 < 300);
    // 같으면 변경(라운드 생성) 시 응답
    t0 = Date.now();
    const waiting = h.api('GET', `/api/play/state?wait=1&since=${v}`, { token: p.playerToken });
    const waitingPj = h.api('GET', `/api/projector/state?wait=1&since=${v}`, { token: s.projectorToken });
    const waitingT = h.api('GET', `/api/sessions/${s.sessionId}?wait=1&since=${v}`, { token: tt });
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(h.app.manager.waiterCount(), 3);
    await h.api('POST', `/api/sessions/${s.sessionId}/rounds`, { token: tt });
    r = await waiting;
    assert.ok(r.json.version > v);
    assert.equal(r.json.round.state, 'LOBBY');
    assert.ok(Date.now() - t0 < 350);
    assert.ok((await waitingPj).json.version > v);
    assert.ok((await waitingT).json.version > v);
    // 시간 초과 → 같은 버전
    const v2 = r.json.version;
    t0 = Date.now();
    r = await h.api('GET', `/api/play/state?wait=1&since=${v2}`, { token: p.playerToken });
    assert.equal(r.json.version, v2);
    assert.ok(Date.now() - t0 >= 380);
    // 서버 시계 전환(타이머)도 대기자를 깨운다
    const rid = r.json.round.roundId;
    await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/start`, { token: tt });
    const v3 = (await h.api('GET', '/api/play/state', { token: p.playerToken })).json.version;
    const w = h.api('GET', `/api/play/state?wait=1&since=${v3}`, { token: p.playerToken });
    await new Promise((res) => setTimeout(res, 50));
    h.clock.advance(3000);
    r = await w;
    assert.equal(r.json.round.state, 'PLAYING');
    assert.ok(r.json.play.question);
    assert.equal(h.app.manager.waiterCount(), 0);
  } finally {
    await h.close();
  }
});

test('파일 저장소 모드 앱: 재시작 후 세션·토큰(고정 TOKEN_SECRET)·진행 복구, 원래 endAt에 마감', async () => {
  const dir = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'blitz-app-'));
  const dataFile = path.join(dir, 'state.json');
  const clock = createManualClock();
  const common = { storageMode: 'file', dataFile, tokenSecret: 'fixed-secret-for-test-'.padEnd(40, 'x'), clock };
  let h = await startApp(common);
  let s, p, rid, endAt;
  try {
    const tt = await h.teacher();
    s = await h.newSession(tt, { durationSec: 30 });
    p = (await h.join(s.joinCode)).json;
    const started = await h.startPlaying(tt, s.sessionId);
    rid = started.rid;
    endAt = started.round.endAt;
    let q = (await h.api('GET', '/api/play/state', { token: p.playerToken })).json.play.question;
    for (let i = 0; i < 3; i++) q = (await h.api('POST', '/api/play/answer', { token: p.playerToken, body: { roundId: rid, questionId: q.questionId, optionId: null, idempotencyKey: `f${i}` } })).json.nextQuestion;
  } finally {
    await h.close();
  }
  h = await startApp(common);
  try {
    const st = await h.api('GET', '/api/play/state', { token: p.playerToken });
    assert.equal(st.status, 200);
    assert.equal(st.json.play.nextIndex, 3);
    assert.equal(st.json.round.endAt, endAt);
    const pj = await h.api('GET', '/api/projector/state', { token: s.projectorToken });
    assert.equal(pj.status, 200);
    h.clock.advance(endAt - h.clock.now() - 1);
    assert.equal((await h.api('GET', '/api/play/state', { token: p.playerToken })).json.round.state, 'PLAYING');
    h.clock.advance(1);
    assert.equal((await h.api('GET', '/api/play/state', { token: p.playerToken })).json.round.state, 'LOCKED');
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('/api/health는 /healthz와 같은 내용(브라우저용, Cloud Run이 /healthz를 가로챔)', async () => {
  const d = await startApp();
  try {
    const a = await d.api('GET', '/healthz');
    const b = await d.api('GET', '/api/health');
    assert.equal(b.status, 200);
    assert.deepEqual(b.json, a.json);
    assert.ok(b.json.contentLabel.length > 0);
  } finally { await d.close(); }
});

test('JS·CSS는 no-cache(새 판 반입 직후 옛 파일과 섞이지 않게)', async () => {
  const d = await startApp();
  try {
    for (const p of ['/js/api.js', '/assets/app.css', '/index.html']) {
      const r = await d.api('GET', p, { raw: true });
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('cache-control'), 'no-cache', p);
      await r.arrayBuffer();
    }
  } finally { await d.close(); }
});

test('정적 파일: ETag 재검증 304, brotli·gzip 압축, 사람용 404 안내 페이지, HTTPS일 때만 HSTS', async () => {
  const h = await startApp({ trustProxy: true });
  try {
    const r1 = await fetch(`${h.base}/assets/app.css`, { headers: { 'Accept-Encoding': 'br, gzip' } });
    const body = Buffer.from(await r1.arrayBuffer());
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('content-encoding'), 'br');
    assert.equal(r1.headers.get('vary'), 'Accept-Encoding');
    const etag = r1.headers.get('etag');
    assert.match(etag, /^"[A-Za-z0-9_-]{22}"$/);
    const raw = (await import('node:fs')).readFileSync(new URL('../../public/assets/app.css', import.meta.url));
    assert.ok(Number(r1.headers.get('content-length')) < raw.length / 2, '압축 효과(전송 크기)');
    assert.deepEqual(body, raw); // fetch가 자동으로 풀어 준 내용 = 원본
    const gz = await fetch(`${h.base}/assets/app.css`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gz.headers.get('content-encoding'), 'gzip');
    await gz.arrayBuffer();
    const plain = await fetch(`${h.base}/assets/app.css`, { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(plain.headers.get('content-encoding'), null);
    assert.equal(Number(plain.headers.get('content-length')), raw.length);
    await plain.arrayBuffer();
    const r304 = await fetch(`${h.base}/assets/app.css`, { headers: { 'If-None-Match': etag } });
    assert.equal(r304.status, 304);
    assert.equal(r304.headers.get('etag'), etag);
    const nf = await fetch(`${h.base}/no-such-page`, { headers: { Accept: 'text/html' } });
    assert.equal(nf.status, 404);
    assert.match(await nf.text(), /페이지를 찾을 수 없어요/);
    const nf2 = await fetch(`${h.base}/no-such.js`);
    assert.equal(nf2.status, 404);
    assert.doesNotMatch(await nf2.text(), /<html/);
    const https = await fetch(`${h.base}/api/health`, { headers: { 'X-Forwarded-Proto': 'https' } });
    assert.equal(https.headers.get('strict-transport-security'), 'max-age=15552000');
    await https.arrayBuffer();
    const http = await fetch(`${h.base}/api/health`);
    assert.equal(http.headers.get('strict-transport-security'), null);
    await http.arrayBuffer();
  } finally {
    await h.close();
  }
});
