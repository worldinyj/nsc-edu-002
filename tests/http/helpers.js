// HTTP 통합 테스트 도우미: 합성 콘텐츠 + 수동 시계로 앱을 임시 포트에 띄운다.
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/app.js';
import { makeConfig } from '../../server/config.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SYNTHETIC_DIR = path.join(ROOT, 'content', 'synthetic');
process.env.CONTENT_DIR = SYNTHETIC_DIR;

/** 수동 시계: now()는 advance()로만 움직이고, 타이머는 그 사이 시각 순서대로 실행된다. */
export function createManualClock(start = Date.UTC(2027, 0, 2, 0, 0, 0)) {
  let t = start;
  const timers = new Set();
  return {
    now: () => t,
    setTimeout(fn, ms) {
      const h = { at: t + Math.max(0, ms), fn };
      timers.add(h);
      return h;
    },
    clearTimeout(h) {
      timers.delete(h);
    },
    advance(ms) {
      const target = t + ms;
      for (;;) {
        let next = null;
        for (const h of timers) if (h.at <= target && (!next || h.at < next.at)) next = h;
        if (!next) break;
        timers.delete(next);
        t = Math.max(t, next.at);
        next.fn();
      }
      t = target;
    },
    pending: () => timers.size,
  };
}

export const TEACHER_KEY = randomBytes(24).toString('base64url'); // 테스트마다 무작위(고정 기본 키 없음)

export async function startApp(overrides = {}) {
  const clock = overrides.clock || createManualClock();
  const config = makeConfig({
    contentDir: SYNTHETIC_DIR,
    teacherKey: TEACHER_KEY,
    clock,
    longPollMs: 2000,
    liveCoalesceMs: 20,
    rateLimits: { joinPerMin: 10_000, loginPerMin: 10_000, answerPerSec: 10_000 },
    ...overrides,
    rateLimits: { joinPerMin: 10_000, loginPerMin: 10_000, answerPerSec: 10_000, ...(overrides.rateLimits || {}) },
  });
  const app = createApp(config);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function api(method, p, { token, body, headers = {}, raw = false } = {}) {
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), redirect: 'manual' });
    if (raw) return res;
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, json, text, headers: res.headers };
  }

  async function teacher() {
    const r = await api('POST', '/api/teacher/login', { body: { key: TEACHER_KEY } });
    if (r.status !== 200) throw new Error('login failed ' + r.status + ' ' + r.text);
    return r.json.teacherToken;
  }

  async function newSession(tt, settings) {
    const r = await api('POST', '/api/sessions', { token: tt, body: settings ? { settings } : {} });
    if (r.status !== 201) throw new Error('create failed ' + r.status + ' ' + r.text);
    return r.json;
  }

  async function join(code, extra = {}) {
    const r = await api('POST', '/api/join', { body: { joinCode: code, showAlias: true, ...extra } });
    return r;
  }

  async function startPlaying(tt, sid) {
    let r = await api('POST', `/api/sessions/${sid}/rounds`, { token: tt });
    if (r.status !== 201) throw new Error('round ' + r.status + r.text);
    const rid = r.json.round.roundId;
    r = await api('POST', `/api/sessions/${sid}/rounds/${rid}/start`, { token: tt });
    if (r.status !== 200) throw new Error('start ' + r.status + r.text);
    clock.advance(3000);
    return { rid, round: r.json.round };
  }

  return {
    app,
    base,
    clock,
    api,
    teacher,
    newSession,
    join,
    startPlaying,
    close: () => app.close(),
  };
}

/** 정답 정보(서버 전용 키)를 가진 키를 깊게 찾는다. 값이 null인 것은 무시. */
export const SECRET_KEYS = ['answerOptionId', 'explanation', 'explanations', 'correct', 'correctLabel', 'reviewText', 'sourceRef', 'principleId', 'attributeId', 'isCoWinner', 'coWinners', 'distribution', 'topScore', 'score', 'accuracy', 'review', 'answers', 'confusing', 'byPrinciple'];
export function findSecretKeys(obj, keys = SECRET_KEYS, p = '$', out = []) {
  if (Array.isArray(obj)) obj.forEach((v, i) => findSecretKeys(v, keys, `${p}[${i}]`, out));
  else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (keys.includes(k) && v !== null && v !== undefined) out.push(`${p}.${k}`);
      findSecretKeys(v, keys, `${p}.${k}`, out);
    }
  }
  return out;
}

/** 서버 덱(정답 포함)을 테스트에서 직접 읽는다 — 정답 선택지를 고르기 위함. */
export function serverRound(app, sid) {
  const s = app.store.get(sid);
  return s.rounds.find((r) => r.roundId === s.currentRoundId);
}
export function correctOption(app, sid, questionId) {
  const q = serverRound(app, sid).deck.questions.find((x) => x.questionId === questionId);
  return q.answerOptionId;
}
export function wrongOption(app, sid, questionId) {
  const q = serverRound(app, sid).deck.questions.find((x) => x.questionId === questionId);
  return q.options.find((o) => o.optionId !== q.answerOptionId).optionId;
}
