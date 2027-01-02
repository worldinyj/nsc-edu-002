#!/usr/bin/env node
// SAFETY BLITZ 60 부하 시험: 앱을 같은 프로세스에서 임시 포트로 띄우고(합성 콘텐츠, 실제 시계)
// 가상 참가자 N명이 참가 → 롱폴 대기 → 동시 플레이(300~1500ms 생각 시간, 일부 중복 재전송·스킵) → 공개까지 진행한다.
// 사용: node scripts/load-test.js --players 100 --duration 15 --out /tmp/load-100.json [--base http://host:port]
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const out = { players: 100, duration: 60, out: null, dupRate: 0.1, skipRate: 0.1, base: null, storage: 'memory', teacherKey: process.env.TEACHER_KEY || null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--players') (out.players = Number(v)), i++;
    else if (a === '--duration') (out.duration = Number(v)), i++;
    else if (a === '--out') (out.out = v), i++;
    else if (a === '--dup-rate') (out.dupRate = Number(v)), i++;
    else if (a === '--skip-rate') (out.skipRate = Number(v)), i++;
    else if (a === '--base') (out.base = v), i++;
    else if (a === '--storage') (out.storage = v), i++;
    else if (a === '--help') {
      console.log('node scripts/load-test.js --players 100 --duration 60 --out result.json [--storage memory|file] [--dup-rate 0.1] [--skip-rate 0.1] [--base URL (외부 서버, TEACHER_KEY 환경변수 필요)]');
      process.exit(0);
    }
  }
  if (!Number.isInteger(out.players) || out.players < 1) throw new Error('--players는 1 이상의 정수');
  if (!Number.isInteger(out.duration) || out.duration < 15 || out.duration > 300) throw new Error('--duration은 15..300');
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

function pct(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)] * 10) / 10;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const lat = new Map(); // label -> ms[]
  const httpFailures = { network: 0, byStatus: {} };
  let app = null;
  let base = args.base;
  let teacherKey = args.teacherKey;

  if (!base) {
    process.env.CONTENT_DIR = path.join(ROOT, 'content', 'synthetic');
    const { createApp } = await import('../server/app.js');
    const { makeConfig } = await import('../server/config.js');
    teacherKey = randomBytes(24).toString('base64url');
    const big = args.players * 10 + 1000;
    const config = makeConfig({
      contentDir: path.join(ROOT, 'content', 'synthetic'),
      teacherKey,
      // 한 IP에서 모든 가상 참가자가 접속하므로 참가·로그인 한도를 높인다(답변 한도는 기본 10/초/참가자 유지)
      rateLimits: {
        joinPerMin: Number(process.env.RATE_LIMIT_JOIN_PER_MIN) || big,
        loginPerMin: Number(process.env.RATE_LIMIT_LOGIN_PER_MIN) || big,
        answerPerSec: Number(process.env.RATE_LIMIT_ANSWER_PER_SEC) || 10,
      },
      logger: { info() {}, error: (m) => console.error(m) },
      storageMode: args.storage === 'file' ? 'file' : 'memory',
      dataFile: path.join(fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'blitz-load-')), 'state.json'),
    });
    app = createApp(config);
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${app.server.address().port}`;
  } else if (!teacherKey) {
    throw new Error('--base 사용 시 TEACHER_KEY 환경변수가 필요합니다');
  }

  async function call(label, method, p, { token, body, expect = [200, 201], timeoutMs = 30_000 } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      httpFailures.network++;
      return { ok: false, network: true, error: err.message };
    }
    const text = await res.text();
    const ms = performance.now() - t0;
    if (!lat.has(label)) lat.set(label, []);
    lat.get(label).push(ms);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    if (!expect.includes(res.status)) {
      const k = `${label}:${res.status}`;
      httpFailures.byStatus[k] = (httpFailures.byStatus[k] || 0) + 1;
      return { ok: false, status: res.status, json };
    }
    return { ok: true, status: res.status, json };
  }

  const started = Date.now();
  const login = await call('login', 'POST', '/api/teacher/login', { body: { key: teacherKey } });
  if (!login.ok) throw new Error('강사 로그인 실패 ' + login.status);
  const tt = login.json.teacherToken;
  const created = await call('createSession', 'POST', '/api/sessions', { token: tt, body: { settings: { durationSec: args.duration, mode: 'principle_match' } } });
  if (!created.ok) throw new Error('세션 생성 실패');
  const sid = created.json.sessionId;
  const code = created.json.joinCode;

  // ---- 참가 ----
  const joins = { ok: 0, failed: 0 };
  const players = [];
  const batch = 25;
  for (let i = 0; i < args.players; i += batch) {
    const part = await Promise.all(
      Array.from({ length: Math.min(batch, args.players - i) }, async () => {
        const chk = await call('joinCheck', 'GET', `/api/join/${code}`);
        const r = await call('join', 'POST', '/api/join', { body: { joinCode: code, showAlias: Math.random() < 0.7 } });
        if (r.ok && chk.ok) joins.ok++;
        else joins.failed++;
        return r.ok ? r.json : null;
      }),
    );
    for (const p of part) if (p) players.push({ ...p, accepted: new Set(), keysSent: 0, dupSent: 0, acceptedCount: 0 });
  }

  // ---- 대기실 롱폴 ----
  const counters = { sent: 0, accepted: 0, duplicate: 0, rejected: {}, retriesAfterNetwork: 0, rateLimited: 0 };
  let round = null;
  const lobbyWaiters = players.map(async (p) => {
    let since = 0;
    for (let i = 0; i < 20; i++) {
      const r = await call('state.longpoll', 'GET', `/api/play/state?wait=1&since=${since}`, { token: p.playerToken });
      if (!r.ok) {
        await sleep(200);
        continue;
      }
      since = r.json.version;
      if (r.json.round && ['PLAYING', 'LOCKED', 'RESULTS'].includes(r.json.round.state)) return r.json;
      if (r.json.round && r.json.round.state === 'COUNTDOWN') {
        // 표시용: 서버 startAt까지 대기 후 상태 조회
        await sleep(Math.max(0, r.json.round.startAt - r.json.serverNow) + 20);
      }
    }
    return null;
  });

  // 강사: 라운드 생성 → 시작 (참가자 롱폴이 걸린 뒤)
  await sleep(300);
  const rr = await call('createRound', 'POST', `/api/sessions/${sid}/rounds`, { token: tt });
  const rid = rr.json.round.roundId;
  const st = await call('start', 'POST', `/api/sessions/${sid}/rounds/${rid}/start`, { token: tt });
  round = st.json.round;
  const endAtLocal = Date.now() + (round.endAt - st.json.serverNow);

  // 강사 롱폴 모니터
  let teacherPolls = 0;
  let monitoring = true;
  const monitor = (async () => {
    let since = st.json.version;
    while (monitoring) {
      const r = await call('teacher.longpoll', 'GET', `/api/sessions/${sid}?wait=1&since=${since}`, { token: tt });
      teacherPolls++;
      if (r.ok) since = r.json.version;
      if (r.ok && r.json.round && ['LOCKED', 'RESULTS'].includes(r.json.round.state)) break;
    }
  })();

  const firstStates = await Promise.all(lobbyWaiters);

  // ---- 플레이 ----
  async function sendAnswer(p, body) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await call('answer', 'POST', '/api/play/answer', { token: p.playerToken, body, expect: [200, 429] });
      if (r.network) {
        counters.retriesAfterNetwork++;
        await sleep(100);
        continue;
      }
      if (r.status === 429) {
        counters.rateLimited++;
        await sleep(300);
        continue;
      }
      return r.ok ? r.json : null;
    }
    return null;
  }

  function record(p, key, ack) {
    if (!ack) return;
    if (ack.duplicate) counters.duplicate++;
    if (ack.accepted) {
      if (!p.accepted.has(key)) {
        p.accepted.add(key);
        if (!ack.duplicate) counters.accepted++;
      }
    } else counters.rejected[ack.reason] = (counters.rejected[ack.reason] || 0) + 1;
  }

  const lockedRejects = { afterEnd: 0 };
  await Promise.all(
    players.map(async (p, idx) => {
      const s0 = firstStates[idx];
      let q = s0?.play?.question || null;
      let n = 0;
      while (q) {
        await sleep(rand(300, 1500));
        const optionId = Math.random() < args.skipRate ? null : q.options[Math.floor(Math.random() * q.options.length)].optionId;
        const key = `${p.playerId.slice(-8)}-${rid.slice(-6)}-${n++}`;
        const body = { roundId: rid, questionId: q.questionId, optionId, idempotencyKey: key };
        counters.sent++;
        const dup = Math.random() < args.dupRate;
        const sends = [sendAnswer(p, body)];
        if (dup) {
          p.dupSent++;
          counters.sent++;
          sends.push(sleep(rand(0, 40)).then(() => sendAnswer(p, body))); // 더블 탭·재전송 흉내
        }
        const acks = await Promise.all(sends);
        for (const a of acks) record(p, key, a);
        const ack = acks.find((a) => a && a.accepted) || acks.find(Boolean);
        if (!ack) break;
        if (!ack.accepted && ack.reason === 'LOCKED') {
          if (Date.now() >= endAtLocal - 50) lockedRejects.afterEnd++;
          break;
        }
        q = ack.nextQuestion;
        if (!ack.accepted && ack.reason === 'OUT_OF_ORDER') q = ack.nextQuestion; // 서버 기준으로 재동기화
      }
    }),
  );

  // 마감까지 대기 후 확인
  await sleep(Math.max(0, endAtLocal - Date.now()) + 300);
  monitoring = false;
  const locked = await call('teacher.get', 'GET', `/api/sessions/${sid}`, { token: tt });
  await monitor.catch(() => {});
  const serverLive = locked.json.live;
  const reveal = await call('reveal', 'POST', `/api/sessions/${sid}/rounds/${rid}/reveal`, { token: tt });
  const results = reveal.json?.results;

  // 개인 결과 조회(동시)
  let resultFetchOk = 0;
  let sumAnswered = 0;
  let mismatchPlayers = 0;
  await Promise.all(
    players.map(async (p) => {
      const r = await call('result', 'GET', `/api/play/result?roundId=${rid}`, { token: p.playerToken });
      if (!r.ok) return;
      resultFetchOk++;
      const serverCount = r.json.answered + r.json.skipped;
      sumAnswered += serverCount;
      if (serverCount !== p.accepted.size) mismatchPlayers++;
    }),
  );
  const clientAccepted = players.reduce((a, p) => a + p.accepted.size, 0);

  // 지연 통계
  const latency = {};
  for (const [label, arr] of lat) {
    const s = arr.slice().sort((a, b) => a - b);
    latency[label] = { count: s.length, p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), max: Math.round(s.at(-1) * 10) / 10 };
  }
  const failuresTotal = httpFailures.network + Object.values(httpFailures.byStatus).reduce((a, b) => a + b, 0);
  const summary = {
    when: new Date().toISOString(),
    mode: app ? 'in-process' : 'external',
    storage: app ? app.store.kind : 'external',
    players: args.players,
    durationSec: args.duration,
    joins,
    answers: {
      sent: counters.sent,
      accepted: counters.accepted,
      duplicateAcks: counters.duplicate,
      duplicateResendsSent: players.reduce((a, p) => a + p.dupSent, 0),
      rejected: counters.rejected,
      rateLimited429: counters.rateLimited,
      networkRetries: counters.retriesAfterNetwork,
      lockedAfterEnd: lockedRejects.afterEnd,
    },
    verification: {
      clientAcceptedUnique: clientAccepted,
      serverTotalAnswers: serverLive?.totalAnswers ?? null,
      serverSumPlayerResults: sumAnswered,
      lostAnswers: clientAccepted - sumAnswered,
      extraServerAnswers: (serverLive?.totalAnswers ?? 0) - clientAccepted,
      playersMismatched: mismatchPlayers,
      resultFetchOk,
      roundStateAfterEnd: locked.json?.round?.state ?? null,
      participants: results?.participants ?? null,
      topScore: results?.topScore ?? null,
      coWinners: results ? { count: results.coWinners.aliases.length + results.coWinners.hiddenCount, none: results.coWinners.none } : null,
      totalsMatch: clientAccepted === sumAnswered && clientAccepted === (serverLive?.totalAnswers ?? -1),
    },
    httpFailures: { total: failuresTotal, ...httpFailures },
    teacherLongPollResponses: teacherPolls,
    latencyMs: latency,
    wallClockSec: Math.round((Date.now() - started) / 100) / 10,
  };
  summary.pass =
    joins.failed === 0 &&
    summary.verification.totalsMatch &&
    summary.verification.playersMismatched === 0 &&
    failuresTotal === 0 &&
    summary.verification.roundStateAfterEnd === 'LOCKED' &&
    resultFetchOk === players.length;

  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(summary, null, 2));
  }
  const L = (k) => (latency[k] ? `p50 ${latency[k].p50} / p95 ${latency[k].p95} / p99 ${latency[k].p99} ms (n=${latency[k].count})` : '-');
  console.log(`[load] players=${args.players} duration=${args.duration}s joins ok=${joins.ok} failed=${joins.failed}`);
  console.log(`[load] answers sent=${counters.sent} accepted=${counters.accepted} duplicateAcks=${counters.duplicate} rejected=${JSON.stringify(counters.rejected)} 429=${counters.rateLimited}`);
  console.log(`[load] verify clientAccepted=${clientAccepted} serverTotal=${serverLive?.totalAnswers} sumResults=${sumAnswered} lost=${summary.verification.lostAnswers} extra=${summary.verification.extraServerAnswers} mismatchedPlayers=${mismatchPlayers}`);
  console.log(`[load] http failures=${failuresTotal} ${JSON.stringify(httpFailures)}`);
  for (const k of ['join', 'answer', 'result', 'state.longpoll', 'reveal']) console.log(`[load] ${k.padEnd(15)} ${L(k)}`);
  console.log(`[load] ${summary.pass ? 'PASS' : 'FAIL'}${args.out ? ' → ' + args.out : ''}`);
  if (app) await app.close();
  process.exit(summary.pass ? 0 : 1);
}

main().catch((err) => {
  console.error('[load] 오류:', err);
  process.exit(2);
});
