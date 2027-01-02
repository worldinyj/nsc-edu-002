#!/usr/bin/env node
// SAFETY BLITZ 60 재시작 복구 시험 (STORAGE_MODE=file).
// 서버를 자식 프로세스로 띄우고 세션·참가·답변 진행 중 kill -9 → 재시작 → 다음을 검증한다.
//  1) 세션·강사/참가자/프로젝터 토큰(고정 TOKEN_SECRET) 유효
//  2) 수락 응답을 받은 답은 모두 남아 있음: 같은 멱등 키 재전송이 duplicate:true
//  3) nextIndex가 이어지고, 라운드 endAt이 원래 값이며 그 시각에 마감(LOCKED)
//  4) 공개 후 개인 점수 = 클라이언트가 보낸 답 + 서버 덱 정답으로 계산한 기대 점수
// 사용: node scripts/recovery-test.js [--players 20] [--duration 20] [--minutes 0] [--out file.json]
//   --minutes M: M분 동안 사이클(새 세션 → 도중 kill -9 → 재시작 → 검증)을 반복하는 소크 시험
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

function parseArgs(argv) {
  const o = { players: 20, duration: 20, minutes: 0, out: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--players') (o.players = Number(v)), i++;
    else if (a === '--duration') (o.duration = Number(v)), i++;
    else if (a === '--minutes') (o.minutes = Number(v)), i++;
    else if (a === '--out') (o.out = v), i++;
    else if (a === '--keep') o.keep = true;
  }
  if (!(o.duration >= 15 && o.duration <= 300)) throw new Error('--duration은 15..300');
  return o;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blitz-recovery-'));
  const dataFile = path.join(dir, 'state.json');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const teacherKey = randomBytes(24).toString('base64url');
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    STORAGE_MODE: 'file',
    DATA_FILE: dataFile,
    TOKEN_SECRET: randomBytes(32).toString('base64url'),
    TEACHER_KEY: teacherKey,
    CONTENT_DIR: path.join(ROOT, 'content', 'synthetic'),
    RELEASE_PROFILE: 'preview',
    LOG_REQUESTS: '0',
    RATE_LIMIT_JOIN_PER_MIN: '100000',
    RATE_LIMIT_LOGIN_PER_MIN: '100000',
    RATE_LIMIT_ANSWER_PER_SEC: process.env.RATE_LIMIT_ANSWER_PER_SEC || '10',
  };
  let child = null;
  let starts = 0;

  async function start() {
    child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    starts++;
    let errBuf = '';
    child.stderr.on('data', (d) => (errBuf += d.toString()));
    child.stdout.on('data', () => {});
    const t0 = Date.now();
    for (;;) {
      try {
        const r = await fetch(base + '/healthz');
        if (r.ok) return Date.now() - t0;
      } catch {}
      if (Date.now() - t0 > 15_000) throw new Error('서버가 뜨지 않음: ' + errBuf.slice(0, 500));
      await sleep(50);
    }
  }
  function kill9() {
    return new Promise((resolve) => {
      child.once('exit', () => resolve());
      child.kill('SIGKILL');
    });
  }

  async function call(method, p, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
        const text = await res.text();
        if (res.status === 429 && attempt < 5) {
          await sleep(Number(res.headers.get('retry-after') || 1) * 1000);
          continue; // 요청 제한: 안내된 시간 후 같은 요청 재시도
        }
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        return { status: res.status, json, network: false };
      } catch (err) {
        return { status: 0, json: null, network: true, error: err.message };
      }
    }
  }

  const cycles = [];
  const deadline = Date.now() + args.minutes * 60_000;
  const restartMs = [];
  restartMs.push(await start());

  let cycleNo = 0;
  do {
    cycleNo++;
    const c = { cycle: cycleNo, checks: {}, problems: [] };
    const fail = (m) => c.problems.push(m);
    const tt = (await call('POST', '/api/teacher/login', { body: { key: teacherKey } })).json?.teacherToken;
    if (!tt) throw new Error('로그인 실패');
    const s = (await call('POST', '/api/sessions', { token: tt, body: { settings: { durationSec: args.duration } } })).json;
    const sid = s.sessionId;
    const players = [];
    for (let i = 0; i < args.players; i++) {
      const j = await call('POST', '/api/join', { body: { joinCode: s.joinCode, showAlias: i % 2 === 0 } });
      players.push({ ...j.json, sent: [], unknown: null });
    }
    const rr = await call('POST', `/api/sessions/${sid}/rounds`, { token: tt });
    const rid = rr.json.round.roundId;
    const st = await call('POST', `/api/sessions/${sid}/rounds/${rid}/start`, { token: tt });
    const endAt = st.json.round.endAt;
    const offset = st.json.serverNow - Date.now();
    const localEnd = endAt - offset;
    await sleep(st.json.round.startAt - st.json.serverNow + 30);

    // 답하는 루프: stopFlag가 켜지면 멈춤. 네트워크 오류 시 그 요청은 '미확인'으로 남긴다.
    let stop = false;
    async function playLoop(p, firstQ, minThink, maxThink) {
      let q = firstQ;
      while (q && !stop) {
        await sleep(rand(minThink, maxThink));
        if (stop) break;
        const opt = Math.random() < 0.15 ? null : q.options[Math.floor(Math.random() * q.options.length)].optionId;
        const body = { roundId: rid, questionId: q.questionId, optionId: opt, idempotencyKey: `${p.playerId.slice(-6)}-${p.sent.length}-${cycleNo}` };
        const r = await call('POST', '/api/play/answer', { token: p.playerToken, body });
        if (r.network) {
          p.unknown = body;
          return;
        }
        if (r.status !== 200) return;
        if (r.json.accepted) p.sent.push(body);
        if (!r.json.accepted) return;
        q = r.json.nextQuestion;
      }
    }
    const firstQs = await Promise.all(players.map(async (p) => (await call('GET', '/api/play/state', { token: p.playerToken })).json?.play?.question));
    const loops = players.map((p, i) => playLoop(p, firstQs[i], 250, 900));

    // 플레이 시간의 약 35% 지점에서 답변이 오가는 중에 kill -9
    const killAt = Date.now() + Math.max(1500, (localEnd - Date.now()) * 0.35);
    await sleep(Math.max(0, killAt - Date.now()));
    const beforeKill = players.reduce((a, p) => a + p.sent.length, 0);
    await kill9();
    stop = true;
    await Promise.all(loops);
    const rs = await start();
    restartMs.push(rs);
    c.checks.acceptedBeforeKill = beforeKill;
    c.checks.inFlightUnknown = players.filter((p) => p.unknown).length;
    c.checks.restartMs = rs;

    // 1) 토큰·세션
    const tg = await call('GET', `/api/sessions/${sid}`, { token: tt });
    if (tg.status !== 200) fail(`강사 토큰/세션 복구 실패 ${tg.status}`);
    if (tg.json?.round?.roundId !== rid) fail('라운드 ID 불일치');
    if (tg.json?.round?.endAt !== endAt) fail(`endAt 변경됨 ${tg.json?.round?.endAt} ≠ ${endAt}`);
    const pj = await call('GET', '/api/projector/state', { token: s.projectorToken });
    if (pj.status !== 200) fail(`프로젝터 토큰 복구 실패 ${pj.status}`);

    // 2) 수락된 답 보존: 같은 키 재전송 → duplicate:true
    let lost = 0;
    let dupOk = 0;
    let nextIndexOk = 0;
    await Promise.all(players.map(async (p) => {
      const ps = await call('GET', '/api/play/state', { token: p.playerToken });
      if (ps.status !== 200) {
        fail(`참가자 토큰 복구 실패 ${ps.status}`);
        return;
      }
      for (const body of p.sent) {
        const r = await call('POST', '/api/play/answer', { token: p.playerToken, body });
        if (r.json?.accepted && r.json.duplicate) dupOk++;
        else lost++;
      }
      // 미확인 요청은 재전송(클라이언트 재시도): 이미 수락됐으면 duplicate, 아니면 지금 처리
      if (p.unknown) {
        const r = await call('POST', '/api/play/answer', { token: p.playerToken, body: p.unknown });
        if (r.json?.accepted) p.sent.push(p.unknown);
      }
      const ps2 = await call('GET', '/api/play/state', { token: p.playerToken });
      if (ps2.json?.play && ps2.json.play.nextIndex === p.sent.length) nextIndexOk++;
      else if (ps2.json?.play) fail(`nextIndex 불일치 ${ps2.json.play.nextIndex} ≠ ${p.sent.length}`);
    }));
    c.checks.lostAcceptedAnswers = lost;
    c.checks.duplicateConfirmed = dupOk;
    c.checks.nextIndexOk = `${nextIndexOk}/${players.length}`;
    if (lost) fail(`수락됐던 답 ${lost}개 유실`);

    // 3) 재시작 후 계속 플레이 → 원래 endAt에 마감
    stop = false;
    const resumeQs = await Promise.all(players.map(async (p) => (await call('GET', '/api/play/state', { token: p.playerToken })).json?.play?.question));
    const loops2 = players.map((p, i) => playLoop(p, resumeQs[i], 250, 900));
    await sleep(Math.max(0, localEnd - Date.now() - 400));
    const pre = await call('GET', `/api/sessions/${sid}`, { token: tt });
    c.checks.stateJustBeforeEnd = pre.json?.round?.state;
    if (pre.json?.round?.state !== 'PLAYING') fail(`endAt 직전 상태가 PLAYING이 아님: ${pre.json?.round?.state}`);
    await sleep(Math.max(0, localEnd - Date.now()) + 150);
    stop = true;
    await Promise.all(loops2);
    const post = await call('GET', `/api/sessions/${sid}`, { token: tt });
    c.checks.stateAfterEnd = post.json?.round?.state;
    if (post.json?.round?.state !== 'LOCKED') fail(`endAt 이후 LOCKED 아님: ${post.json?.round?.state}`);
    const late = players[0];
    const lq = (await call('GET', '/api/play/state', { token: late.playerToken })).json;
    const lateAck = await call('POST', '/api/play/answer', { token: late.playerToken, body: { roundId: rid, questionId: 'x', optionId: null, idempotencyKey: `late-${cycleNo}` } });
    c.checks.lateAnswerReason = lateAck.json?.reason;
    if (lateAck.json?.reason !== 'LOCKED') fail(`마감 후 답이 LOCKED로 거절되지 않음: ${lateAck.json?.reason}`);
    if (lq?.play) fail('마감 후 play 객체가 남아 있음');

    // 4) 점수 = 기대값 (서버 스냅샷의 덱 정답으로 계산)
    await call('POST', `/api/sessions/${sid}/rounds/${rid}/reveal`, { token: tt });
    await sleep(400); // 스냅샷 기록 대기
    const snap = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    const deck = snap.sessions.find((x) => x.sessionId === sid).rounds.find((r) => r.roundId === rid).deck.questions;
    const answerOf = new Map(deck.map((q) => [q.questionId, q.answerOptionId]));
    let scoreOk = 0;
    for (const p of players) {
      const expected = p.sent.filter((b) => b.optionId !== null && b.optionId === answerOf.get(b.questionId)).length;
      const r = await call('GET', `/api/play/result?roundId=${rid}`, { token: p.playerToken });
      if (r.status === 200 && r.json.score === expected && r.json.answered + r.json.skipped === p.sent.length) scoreOk++;
      else fail(`점수 불일치: 기대 ${expected}, 서버 ${r.json?.score} (응답 ${r.json?.answered}+${r.json?.skipped} / 보낸 ${p.sent.length})`);
    }
    c.checks.scoresOk = `${scoreOk}/${players.length}`;
    c.checks.totalAccepted = players.reduce((a, p) => a + p.sent.length, 0);
    await call('POST', `/api/sessions/${sid}/end`, { token: tt });
    c.pass = c.problems.length === 0;
    cycles.push(c);
    console.log(`[recovery] cycle ${cycleNo}: ${c.pass ? 'PASS' : 'FAIL'} ${JSON.stringify(c.checks)}${c.problems.length ? ' problems=' + JSON.stringify(c.problems.slice(0, 5)) : ''}`);

    // 사이클 사이 정상 재시작(SIGTERM 대신 kill -9 한 번 더: 종료 상태 복구 확인)
    if (Date.now() < deadline) {
      await kill9();
      restartMs.push(await start());
      const e = await call('GET', `/api/sessions/${sid}`, { token: tt });
      if (e.json?.state !== 'ENDED') {
        cycles.at(-1).pass = false;
        cycles.at(-1).problems.push('종료 상태가 재시작 후 유지되지 않음');
      }
    }
  } while (Date.now() < deadline);

  await kill9();
  const summary = {
    when: new Date().toISOString(),
    players: args.players,
    durationSec: args.duration,
    minutes: args.minutes,
    cycles: cycles.length,
    serverStarts: starts,
    restartMs: { max: Math.max(...restartMs), values: restartMs.slice(0, 50) },
    passCycles: cycles.filter((c) => c.pass).length,
    details: cycles,
    pass: cycles.every((c) => c.pass),
  };
  if (args.out) fs.writeFileSync(args.out, JSON.stringify(summary, null, 2));
  if (!args.keep) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`[recovery] ${summary.pass ? 'PASS' : 'FAIL'} cycles=${summary.cycles} starts=${starts} maxRestartMs=${summary.restartMs.max}`);
  process.exit(summary.pass ? 0 : 1);
}

main().catch((err) => {
  console.error('[recovery] 오류:', err);
  process.exit(2);
});
