import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, TEACHER_KEY } from './helpers.js';
import { loadConfig } from '../../server/config.js';

test('강사 로그인: 정상·오답·키 미설정(503)·시도 제한', async () => {
  const h = await startApp({ rateLimits: { loginPerMin: 3 } });
  try {
    let r = await h.api('POST', '/api/teacher/login', { body: { key: TEACHER_KEY } });
    assert.equal(r.status, 200);
    assert.match(r.json.teacherToken, /^teacher\./);
    assert.ok(r.json.expiresAt > h.clock.now());
    r = await h.api('POST', '/api/teacher/login', { body: { key: TEACHER_KEY + 'x' } });
    assert.equal(r.status, 401);
    assert.equal(r.json.error.code, 'BAD_TEACHER_KEY');
    assert.match(r.json.error.message, /[가-힣]/);
    r = await h.api('POST', '/api/teacher/login', { body: {} });
    assert.equal(r.status, 401);
    r = await h.api('POST', '/api/teacher/login', { body: { key: TEACHER_KEY } });
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
    h.clock.advance(60_000);
    r = await h.api('POST', '/api/teacher/login', { body: { key: TEACHER_KEY } });
    assert.equal(r.status, 200);
  } finally {
    await h.close();
  }
});

test('TEACHER_KEY 없거나 24자 미만(preview): 로그인 503, 기본 키 없음', async () => {
  for (const teacherKey of [null, 'short-key-123']) {
    const h = await startApp({ teacherKey });
    try {
      const r = await h.api('POST', '/api/teacher/login', { body: { key: teacherKey ?? '' } });
      assert.equal(r.status, 503);
      assert.equal(r.json.error.code, 'TEACHER_LOGIN_DISABLED');
      assert.match(r.json.error.message, /TEACHER_KEY/);
    } finally {
      await h.close();
    }
  }
});

test('production 설정: 필수값 없으면 기동 거부', () => {
  assert.throws(() => loadConfig({ RELEASE_PROFILE: 'production' }), /TEACHER_KEY/);
  assert.throws(() => loadConfig({ RELEASE_PROFILE: 'production', TEACHER_KEY: 'x'.repeat(30), TOKEN_SECRET: 'y'.repeat(40) }), /PUBLIC_ORIGIN/);
  const ok = loadConfig({ RELEASE_PROFILE: 'production', TEACHER_KEY: 'x'.repeat(30), TOKEN_SECRET: 'y'.repeat(40), PUBLIC_ORIGIN: 'https://edu.example.org/' });
  assert.equal(ok.publicOrigin, 'https://edu.example.org');
  const pv = loadConfig({});
  assert.equal(pv.teacherKey, null);
  assert.equal(pv.frameAncestors, "'self'");
  assert.equal(pv.port, 3000);
});

test('역할 분리: 토큰 없음 401, 참가자·프로젝터는 강사 API 불가, 다른 세션 접근 불가', async () => {
  const h = await startApp();
  try {
    const tt = await h.teacher();
    const s1 = await h.newSession(tt);
    const s2 = await h.newSession(tt);
    const p1 = (await h.join(s1.joinCode)).json;
    assert.equal((await h.api('GET', `/api/sessions/${s1.sessionId}`)).status, 401);
    assert.equal((await h.api('GET', `/api/sessions/${s1.sessionId}`, { token: 'garbage' })).status, 401);
    for (const tok of [p1.playerToken, s1.projectorToken]) {
      assert.equal((await h.api('GET', `/api/sessions/${s1.sessionId}`, { token: tok })).status, 403);
      assert.equal((await h.api('POST', `/api/sessions/${s1.sessionId}/rounds`, { token: tok })).status, 403);
      assert.equal((await h.api('POST', `/api/sessions/${s1.sessionId}/end`, { token: tok })).status, 403);
      assert.equal((await h.api('GET', `/api/sessions/${s1.sessionId}/export.csv`, { token: tok })).status, 403);
      assert.equal((await h.api('PATCH', `/api/sessions/${s1.sessionId}/settings`, { token: tok, body: { durationSec: 20 } })).status, 403);
      assert.equal((await h.api('POST', '/api/sessions', { token: tok, body: {} })).status, 403);
    }
    // 프로젝터: 자기 세션 QR만
    assert.equal((await h.api('GET', `/api/sessions/${s1.sessionId}/qr.svg`, { token: s1.projectorToken })).status, 200);
    assert.equal((await h.api('GET', `/api/sessions/${s2.sessionId}/qr.svg`, { token: s1.projectorToken })).status, 403);
    assert.equal((await h.api('GET', `/api/sessions/${s1.sessionId}/qr.svg`, { token: p1.playerToken })).status, 403);
    // 참가자는 프로젝터 상태 불가, 프로젝터는 참가자 API 불가
    assert.equal((await h.api('GET', '/api/projector/state', { token: p1.playerToken })).status, 403);
    assert.equal((await h.api('GET', '/api/play/state', { token: s1.projectorToken })).status, 403);
    assert.equal((await h.api('POST', '/api/play/answer', { token: s1.projectorToken, body: {} })).status, 403);
    // 참가자 토큰의 세션 ID를 다른 세션으로 바꾸면 서명 불일치
    const forged = p1.playerToken.replace(s1.sessionId, s2.sessionId);
    assert.equal((await h.api('GET', '/api/play/state', { token: forged })).status, 401);
    // 프로젝터 상태는 자기 세션
    const pj = await h.api('GET', '/api/projector/state', { token: s2.projectorToken });
    assert.equal(pj.status, 200);
    assert.equal(pj.json.sessionId, s2.sessionId);
  } finally {
    await h.close();
  }
});

test('세션 종료: 참가자·프로젝터 토큰 무효, 참가 코드 무효, 강사는 조회 가능', async () => {
  const h = await startApp();
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt);
    const p = (await h.join(s.joinCode)).json;
    assert.equal((await h.api('GET', '/api/play/state', { token: p.playerToken })).status, 200);
    const e = await h.api('POST', `/api/sessions/${s.sessionId}/end`, { token: tt });
    assert.equal(e.status, 200);
    assert.equal(e.json.state, 'ENDED');
    assert.equal(e.json.projectorToken, null);
    assert.equal((await h.api('GET', '/api/play/state', { token: p.playerToken })).status, 401);
    assert.equal((await h.api('GET', '/api/projector/state', { token: s.projectorToken })).status, 401);
    assert.equal((await h.api('GET', `/api/join/${s.joinCode}`)).status, 404);
    assert.equal((await h.join(s.joinCode)).status, 404);
    assert.equal((await h.api('GET', `/api/sessions/${s.sessionId}`, { token: tt })).status, 200);
    assert.equal((await h.api('POST', `/api/sessions/${s.sessionId}/rounds`, { token: tt })).status, 409);
  } finally {
    await h.close();
  }
});
