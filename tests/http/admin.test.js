// 콘텐츠 관리자 검토(SB-05): 키 분리, 역할 분리, 보고서 형태.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startApp, TEACHER_KEY } from './helpers.js';

const ADMIN_KEY = randomBytes(24).toString('base64url');

test('콘텐츠 관리자 키가 없으면 로그인 503, healthz는 꺼짐 표시', async () => {
  const h = await startApp();
  try {
    const hz = await h.api('GET', '/healthz');
    assert.equal(hz.json.contentAdmin, false);
    const r = await h.api('POST', '/api/admin/login', { body: { key: 'x'.repeat(30) } });
    assert.equal(r.status, 503);
  } finally { await h.close(); }
});

test('강사 키와 같은 관리자 키는 켜지지 않음', async () => {
  const h = await startApp({ contentAdminKey: TEACHER_KEY });
  try {
    const r = await h.api('POST', '/api/admin/login', { body: { key: TEACHER_KEY } });
    assert.equal(r.status, 503);
  } finally { await h.close(); }
});

test('관리자 로그인·보고서, 역할 분리', async () => {
  const h = await startApp({ contentAdminKey: ADMIN_KEY });
  try {
    assert.equal((await h.api('POST', '/api/admin/login', { body: { key: 'wrong-key-wrong-key-wrong' } })).status, 401);
    const login = await h.api('POST', '/api/admin/login', { body: { key: ADMIN_KEY } });
    assert.equal(login.status, 200);
    const at = login.json.adminToken;
    assert.ok(at.startsWith('admin.'));

    const rep = await h.api('GET', '/api/admin/content', { token: at });
    assert.equal(rep.status, 200);
    assert.equal(rep.json.synthetic, true);
    assert.equal(rep.json.principles.length, 10);
    assert.equal(rep.json.principles.reduce((n, p) => n + p.attributes.length, 0), 40);
    assert.ok(rep.json.roleQuestions.length > 0);
    assert.equal(rep.json.validation.framework.ok, true);
    assert.ok(Array.isArray(rep.json.hints));
    assert.ok(rep.json.deckStats.every((d) => d.ok));
    assert.match(rep.headers.get('cache-control') || '', /no-store/);

    // 강사 토큰으로는 관리자 보고서를 못 읽음
    const tt = await h.teacher();
    assert.equal((await h.api('GET', '/api/admin/content', { token: tt })).status, 403);
    // 관리자 토큰으로는 세션을 못 만듦
    assert.equal((await h.api('POST', '/api/sessions', { token: at, body: {} })).status, 403);
    // 토큰 없이 401
    assert.equal((await h.api('GET', '/api/admin/content')).status, 401);
  } finally { await h.close(); }
});

test('참가자·프로젝터 토큰은 관리자 보고서 접근 불가', async () => {
  const h = await startApp({ contentAdminKey: ADMIN_KEY });
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt);
    const j = await h.join(s.joinCode);
    assert.equal((await h.api('GET', '/api/admin/content', { token: j.json.playerToken })).status, 403);
    assert.equal((await h.api('GET', '/api/admin/content', { token: s.projectorToken })).status, 403);
  } finally { await h.close(); }
});
