#!/usr/bin/env node
// SAFETY BLITZ 60 수업 리허설: 실제 시계·실제 HTTP로 강사 1명 + 교육생 N명이 한 세션에서
// 3개 모드(원칙 스피드 매치 → 40속성 키워드 러시 → 직급 행동 디코더)를 차례로 진행하고,
// 마감·공개 뒤 강사/프로젝터/교육생/CSV 결과가 서로 맞는지와 개인정보 규칙을 검사한다.
// 소집단(최소 집단 기준 미만) 세션도 한 번 돌려 숨김 처리를 확인한다. 합성 콘텐츠만 쓴다.
// 사용: node scripts/classroom-rehearsal.js [--players 8] [--duration 15] [--out result.json]
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = { players: 8, duration: 15, out: null };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  const v = process.argv[i + 1];
  if (a === '--players') (args.players = Number(v)), i++;
  else if (a === '--duration') (args.duration = Number(v)), i++;
  else if (a === '--out') (args.out = v), i++;
}
if (!Number.isInteger(args.players) || args.players < 5) throw new Error('--players는 5 이상(소집단 숨김 기준)');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODES = ['principle_match', 'attribute_rush', 'role_decoder'];
const SECRET_KEYS = ['answerOptionId', 'correct', 'isCorrect', 'explanation', 'correctLabel', 'score', 'scores'];
const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  if (!ok) console.error('FAIL', name, detail ?? '');
}
function deepKeys(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => deepKeys(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (out.add(k), deepKeys(x, out));
  return out;
}

process.env.CONTENT_DIR = path.join(ROOT, 'content', 'synthetic');
const { createApp } = await import('../server/app.js');
const { makeConfig } = await import('../server/config.js');
const teacherKey = randomBytes(24).toString('base64url');
const app = createApp(
  makeConfig({
    contentDir: path.join(ROOT, 'content', 'synthetic'),
    teacherKey,
    rateLimits: { joinPerMin: 10_000, loginPerMin: 10_000, answerPerSec: 10 },
    logger: { info() {}, error: (m) => console.error(m) },
  }),
);
await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.server.address().port}`;

async function api(method, p, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

const summary = { startedAt: new Date().toISOString(), players: args.players, durationSec: args.duration, rounds: [] };
try {
  const tt = (await api('POST', '/api/teacher/login', { body: { key: teacherKey } })).json.teacherToken;

  // ---------- 본 세션 ----------
  const s = (await api('POST', '/api/sessions', { token: tt, body: { settings: { durationSec: args.duration, mode: MODES[0] } } })).json;
  const redirect = await fetch(`${base}/j/${s.joinCode}`, { redirect: 'manual' });
  check('QR 주소 /j/코드 → 참가 화면으로 이동', redirect.status === 302 && /play\.html\?c=/.test(redirect.headers.get('location') || ''), redirect.headers.get('location'));
  const qr = await api('GET', `/api/sessions/${s.sessionId}/qr.svg`, { token: tt });
  check('QR 그림(SVG) 생성', qr.status === 200 && qr.text.startsWith('<svg'));

  const players = [];
  for (let i = 0; i < args.players; i++) {
    const showAlias = i % 3 !== 2; // 약 1/3은 별명 비공개
    const j = await api('POST', '/api/join', { body: { joinCode: s.joinCode.toLowerCase(), showAlias } });
    players.push({ ...j.json, showAlias });
  }
  check('전원 참가(코드 대소문자 무관)', players.every((p) => p.playerToken), players.length);
  const aliases = new Set(players.map((p) => p.alias));
  check('자동 별명이 서로 다름', aliases.size === players.length);

  for (const mode of MODES) {
    const info = { mode };
    if (mode !== MODES[0]) {
      const patch = await api('PATCH', `/api/sessions/${s.sessionId}/settings`, { token: tt, body: { mode } });
      check(`${mode}: 설정 변경 수락`, patch.status === 200, patch.json);
    }
    // 대기실 연습 문항(미채점)
    await api('POST', `/api/sessions/${s.sessionId}/practice`, { token: tt, body: { on: true } });
    const pst = (await api('GET', '/api/play/state', { token: players[0].playerToken })).json;
    check(`${mode}: 대기실 연습 문항 표시`, pst.practice?.on && pst.practice.question?.options?.length === 3);
    const pa = await api('POST', '/api/play/practice-answer', {
      token: players[0].playerToken,
      body: { questionId: pst.practice.question.questionId, optionId: pst.practice.question.options[0].optionId },
    });
    check(`${mode}: 연습 답은 즉시 피드백`, pa.status === 200 && typeof pa.json.correct === 'boolean', pa.json);
    await api('POST', `/api/sessions/${s.sessionId}/practice`, { token: tt, body: { on: false } });

    const created = (await api('POST', `/api/sessions/${s.sessionId}/rounds`, { token: tt })).json;
    const rid = created.round.roundId;
    check(`${mode}: 라운드 모드가 설정과 같음`, created.round.mode === mode, created.round.mode);
    const started = (await api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/start`, { token: tt })).json;
    check(`${mode}: 3초 카운트다운`, started.round.state === 'COUNTDOWN' && started.round.startAt - started.serverNow <= 3100 && started.round.startAt - started.serverNow >= 2500, started.round.startAt - started.serverNow);
    await sleep(Math.max(0, started.round.startAt - started.serverNow) + 50);

    // 진행 중 비밀 키 노출 검사 + 같은 문항 순서
    const views = await Promise.all(players.slice(0, 2).map((p) => api('GET', '/api/play/state', { token: p.playerToken })));
    const leaked = views.flatMap((v) => SECRET_KEYS.filter((k) => deepKeys(v.json).has(k)));
    check(`${mode}: 진행 중 교육생 응답에 정답·점수 없음`, leaked.length === 0, leaked);
    check(`${mode}: 모든 교육생이 같은 첫 문항`, views[0].json.play.question.questionId === views[1].json.play.question.questionId);
    const pj0 = (await api('GET', '/api/projector/state', { token: s.projectorToken })).json;
    check(`${mode}: 진행 중 프로젝터에 결과 없음`, pj0.results === null && SECRET_KEYS.every((k) => !deepKeys(pj0).has(k)));
    const q0 = views[0].json.play.question;
    if (mode === 'role_decoder') check('role_decoder: 문항에 직급 표시', typeof q0.promptMeta?.role === 'string' && q0.promptMeta.role.length > 0, q0.promptMeta);

    // 플레이: 각자 생각 시간 0.2~0.8초, 10% 건너뛰기, 마지막 참가자는 무응답
    const endAt = started.round.endAt;
    const sent = new Map();
    await Promise.all(
      players.map(async (p, idx) => {
        if (idx === players.length - 1) return;
        sent.set(p.playerId, 0);
        for (;;) {
          const st = (await api('GET', '/api/play/state', { token: p.playerToken })).json;
          if (!st.play || !st.play.question || Date.now() > endAt - 300) return;
          const q = st.play.question;
          await sleep(200 + Math.random() * 600);
          const optionId = Math.random() < 0.1 ? null : q.options[Math.floor(Math.random() * q.options.length)].optionId;
          const r = await api('POST', '/api/play/answer', {
            token: p.playerToken,
            body: { roundId: rid, questionId: q.questionId, optionId, idempotencyKey: `${p.playerId}.${q.questionId}` },
          });
          if (r.status === 200 && r.json.accepted) sent.set(p.playerId, sent.get(p.playerId) + 1);
          else return;
        }
      }),
    );
    await sleep(Math.max(0, endAt - Date.now()) + 200);
    const late = await api('POST', '/api/play/answer', {
      token: players[0].playerToken,
      body: { roundId: rid, questionId: q0.questionId, optionId: q0.options[0].optionId, idempotencyKey: `late.${rid}` },
    });
    check(`${mode}: 마감 후 답은 거절`, late.json?.accepted === false, late.json);

    const locked = (await api('GET', `/api/sessions/${s.sessionId}`, { token: tt })).json;
    check(`${mode}: 서버 시각에 자동 마감(LOCKED)`, locked.round.state === 'LOCKED', locked.round.state);
    const early = await api('GET', '/api/play/result', { token: players[0].playerToken });
    check(`${mode}: 공개 전 개인 결과 차단`, early.status === 409);

    const revealed = (await api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/reveal`, { token: tt })).json;
    const res = revealed.results;
    const pj = (await api('GET', '/api/projector/state', { token: s.projectorToken })).json;
    const mine = await Promise.all(players.map((p) => api('GET', '/api/play/result', { token: p.playerToken }).then((r) => r.json)));
    const answeredTotal = mine.reduce((a, m) => a + (m.total - m.unanswered), 0);
    const acceptedTotal = [...sent.values()].reduce((a, b) => a + b, 0);
    check(`${mode}: 접수한 답 수 = 결과의 응답 수(유실 0)`, answeredTotal === acceptedTotal, { answeredTotal, acceptedTotal });
    const top = Math.max(...mine.map((m) => m.score));
    check(`${mode}: 강사 결과 최고점 = 개인 최고점`, res.topScore === top, { topScore: res.topScore, top });
    const expectWinners = players.filter((p, i) => mine[i].score === top && top > 0 && p.showAlias).map((p) => p.alias).sort();
    check(`${mode}: 공동 1위는 동의한 사람 별명만`, JSON.stringify([...res.coWinners.aliases].sort()) === JSON.stringify(expectWinners), { got: res.coWinners, expectWinners });
    check(`${mode}: 공동 1위 표시 = 개인 화면 표시`, mine.filter((m) => m.isCoWinner).length === (top > 0 ? mine.filter((m) => m.score === top).length : 0));
    const hiddenAliases = players.filter((p) => !p.showAlias).map((p) => p.alias);
    check(`${mode}: 프로젝터에 비동의자 별명 없음`, hiddenAliases.every((a) => !JSON.stringify(pj).includes(a)));
    check(`${mode}: 프로젝터 결과 = 강사 결과`, JSON.stringify(pj.results) === JSON.stringify(res));
    check(`${mode}: 점수는 1문항 1점(속도 가산 없음)`, mine.every((m) => Number.isInteger(m.score) && m.score >= 0 && m.score <= m.total - m.unanswered));
    check(`${mode}: 틀린·건너뛴 문항 해설 제공`, mine.every((m) => m.review.every((r) => r.correctLabel && typeof r.explanation === 'string')));
    check(`${mode}: 8명 이상이면 분포 공개`, res.suppressed === false && Array.isArray(res.distribution), res.suppressed);
    info.round = rid;
    info.participants = res.participants;
    info.topScore = res.topScore;
    info.coWinners = res.coWinners;
    info.accepted = acceptedTotal;
    summary.rounds.push(info);
  }

  const csv = await api('GET', `/api/sessions/${s.sessionId}/export.csv`, { token: tt });
  check('CSV 3라운드 포함', MODES.every((m) => csv.text.includes(`,${m},`)));
  check('CSV에 별명·참가자 ID 없음', players.every((p) => !csv.text.includes(p.alias) && !csv.text.includes(p.playerId)));
  const end = await api('POST', `/api/sessions/${s.sessionId}/end`, { token: tt });
  check('세션 종료', end.status === 200);
  const after = await api('GET', '/api/play/state', { token: players[0].playerToken });
  check('종료 후 교육생 토큰 무효', after.status === 401 || after.status === 403 || after.json?.state === 'ENDED', after.status);

  // ---------- 소집단 세션 ----------
  const small = (await api('POST', '/api/sessions', { token: tt, body: { settings: { durationSec: 15, mode: 'principle_match' } } })).json;
  const few = [];
  for (let i = 0; i < 3; i++) few.push((await api('POST', '/api/join', { body: { joinCode: small.joinCode, showAlias: true } })).json);
  const r2 = (await api('POST', `/api/sessions/${small.sessionId}/rounds`, { token: tt })).json.round.roundId;
  const st2 = (await api('POST', `/api/sessions/${small.sessionId}/rounds/${r2}/start`, { token: tt })).json;
  await sleep(st2.round.startAt - st2.serverNow + 50);
  const q = (await api('GET', '/api/play/state', { token: few[0].playerToken })).json.play.question;
  await api('POST', '/api/play/answer', { token: few[0].playerToken, body: { roundId: r2, questionId: q.questionId, optionId: q.options[0].optionId, idempotencyKey: 'small.1' } });
  await api('POST', `/api/sessions/${small.sessionId}/rounds/${r2}/close`, { token: tt });
  const sres = (await api('POST', `/api/sessions/${small.sessionId}/rounds/${r2}/reveal`, { token: tt })).json.results;
  check('소집단: 분포·원칙별·헷갈린 문항 숨김', sres.suppressed === true && !sres.distribution?.length && !sres.byPrinciple?.length && !sres.confusing?.length, sres);
  const smallCsv = await api('GET', `/api/sessions/${small.sessionId}/export.csv`, { token: tt });
  check('소집단: CSV 수치 비움', /,true,/.test(smallCsv.text));
} finally {
  await new Promise((r) => app.server.close(r));
  app.close?.();
}

summary.finishedAt = new Date().toISOString();
summary.passed = checks.filter((c) => c.ok).length;
summary.failed = checks.filter((c) => !c.ok).length;
summary.checks = checks;
const text = JSON.stringify(summary, null, 2);
if (args.out) fs.writeFileSync(args.out, text);
console.log(`classroom rehearsal: ${summary.passed} pass, ${summary.failed} fail`);
for (const r of summary.rounds) console.log(`  ${r.mode}: 참가 ${r.participants}, 접수 ${r.accepted}, 최고점 ${r.topScore}, 공동 1위 공개 ${r.coWinners.aliases.length} / 숨김 ${r.coWinners.hiddenCount}`);
process.exit(summary.failed ? 1 : 0);
