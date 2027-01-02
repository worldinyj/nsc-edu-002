import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, findSecretKeys, correctOption, wrongOption, serverRound } from './helpers.js';

async function answer(h, tok, body) {
  return h.api('POST', '/api/play/answer', { token: tok, body });
}

/** 참가자가 PLAYING 상태에서 pick(i)로 n문항 답한다. pick: 'right'|'wrong'|'skip' */
async function play(h, sid, p, rid, picks) {
  let st = (await h.api('GET', '/api/play/state', { token: p.playerToken })).json;
  let q = st.play.question;
  const acks = [];
  for (let i = 0; i < picks.length && q; i++) {
    const kind = picks[i];
    const optionId = kind === 'right' ? correctOption(h.app, sid, q.questionId) : kind === 'wrong' ? wrongOption(h.app, sid, q.questionId) : null;
    const r = await answer(h, p.playerToken, { roundId: rid, questionId: q.questionId, optionId, idempotencyKey: `${p.playerId.slice(-6)}-${i}` });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.accepted, true, r.text);
    acks.push(r.json);
    q = r.json.nextQuestion;
  }
  return acks;
}

test('세션 생성·코드 참가·별명 규칙', async () => {
  const h = await startApp();
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 20 });
    assert.match(s.joinCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    assert.equal(s.joinUrl, `${h.base}/j/${s.joinCode}`);
    assert.equal(s.settings.durationSec, 20);
    assert.equal(s.state, 'LOBBY');
    assert.equal(typeof s.serverNow, 'number');
    assert.ok(s.projectorUrl.includes('/projector.html#t='));
    let r = await h.api('GET', `/api/join/${s.joinCode}`);
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ['contentLabel', 'ok']);
    assert.equal((await h.api('GET', `/api/join/${s.joinCode.toLowerCase()}`)).status, 200);
    assert.equal((await h.api('GET', '/api/join/ZZZZZ0')).status, 404);
    const auto = (await h.join(s.joinCode)).json;
    assert.match(auto.alias, /^\S+ \d{2}$/);
    assert.equal(auto.sessionId, s.sessionId);
    const custom = await h.join(s.joinCode, { alias: '  안전  지킴이 ' });
    assert.equal(custom.status, 201);
    assert.equal(custom.json.alias, '안전 지킴이');
    r = await h.join(s.joinCode, { alias: '안전 지킴이' });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'ALIAS_TAKEN');
    for (const bad of ['가나다라마바사아자차카타파', '<script>', 'a@b.com', 'x\u200b']) {
      r = await h.join(s.joinCode, { alias: bad });
      assert.equal(r.status, 400, bad);
      assert.equal(r.json.error.code, 'BAD_ALIAS');
    }
    r = await h.join(s.joinCode, { showAlias: 'yes' });
    assert.equal(r.status, 400);
    r = await h.join('ABCDE');
    assert.equal(r.status, 404);
    const t = await h.api('GET', `/api/sessions/${s.sessionId}`, { token: tt });
    assert.equal(t.json.playerCount, 2);
  } finally {
    await h.close();
  }
});

test('설정 변경은 다음 라운드부터 적용', async () => {
  const h = await startApp();
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 20 });
    let r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds`, { token: tt });
    const rid = r.json.round.roundId;
    r = await h.api('PATCH', `/api/sessions/${s.sessionId}/settings`, { token: tt, body: { durationSec: 45, mode: 'role_decoder' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.settings.durationSec, 20);
    assert.equal(r.json.nextRoundSettings.durationSec, 45);
    assert.equal(r.json.round.mode, 'principle_match');
    r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/start`, { token: tt });
    assert.equal(r.json.round.endAt - r.json.round.startAt, 20_000);
    assert.equal(r.json.round.startAt - r.json.serverNow, 3000);
    r = await h.api('PATCH', `/api/sessions/${s.sessionId}/settings`, { token: tt, body: { durationSec: 5 } });
    assert.equal(r.status, 400);
    h.clock.advance(23_000);
    r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/reveal`, { token: tt });
    assert.equal(r.status, 200);
    r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds`, { token: tt });
    assert.equal(r.json.round.mode, 'role_decoder');
    assert.equal(r.json.round.durationSec, 45);
    assert.notEqual(r.json.round.roundId, rid);
    assert.deepEqual(r.json.history.map((x) => x.state), ['RESULTS', 'LOBBY']);
  } finally {
    await h.close();
  }
});

test('두 참가자는 같은 덱·순서·보기를 받는다, 재접속 시 nextIndex 유지', async () => {
  const h = await startApp();
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 60 });
    const a = (await h.join(s.joinCode)).json;
    const b = (await h.join(s.joinCode)).json;
    const { rid } = await h.startPlaying(tt, s.sessionId);
    const seenA = [];
    const seenB = [];
    let qa = (await h.api('GET', '/api/play/state', { token: a.playerToken })).json.play.question;
    let qb = (await h.api('GET', '/api/play/state', { token: b.playerToken })).json.play.question;
    for (let i = 0; i < 5; i++) {
      seenA.push(qa);
      seenB.push(qb);
      qa = (await answer(h, a.playerToken, { roundId: rid, questionId: qa.questionId, optionId: qa.options[0].optionId, idempotencyKey: `a${i}` })).json.nextQuestion;
      qb = (await answer(h, b.playerToken, { roundId: rid, questionId: qb.questionId, optionId: null, idempotencyKey: `b${i}` })).json.nextQuestion;
    }
    assert.deepEqual(seenA, seenB);
    // 재접속(같은 토큰으로 상태 조회) → 6번째 문항부터
    const st = (await h.api('GET', '/api/play/state', { token: a.playerToken })).json;
    assert.equal(st.play.nextIndex, 5);
    assert.equal(st.play.answeredCount, 5);
    assert.equal(st.play.skippedCount, 0);
    assert.deepEqual(st.play.question, qa);
    const stb = (await h.api('GET', '/api/play/state', { token: b.playerToken })).json;
    assert.equal(stb.play.skippedCount, 5);
    assert.equal(stb.play.answeredCount, 0);
  } finally {
    await h.close();
  }
});

test('답변 검증: 시작 전·순서·보기·멱등성·재응답·마감·지난 라운드', async () => {
  const h = await startApp();
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 15 });
    const p = (await h.join(s.joinCode)).json;
    let r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds`, { token: tt });
    const rid = r.json.round.roundId;
    const q0 = serverRound(h.app, s.sessionId).deck.questions[0];
    const q1 = serverRound(h.app, s.sessionId).deck.questions[1];
    // 시작 전(LOBBY) 거절
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: q0.options[0].optionId, idempotencyKey: 'k0' });
    assert.equal(r.json.accepted, false);
    assert.equal(r.json.reason, 'NOT_PLAYING');
    await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/start`, { token: tt });
    // 카운트다운 중 거절
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: q0.options[0].optionId, idempotencyKey: 'k0' });
    assert.equal(r.json.reason, 'NOT_PLAYING');
    h.clock.advance(3000);
    // 순서 위반(두 번째 문항 먼저)
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q1.questionId, optionId: q1.options[0].optionId, idempotencyKey: 'k-x' });
    assert.equal(r.json.accepted, false);
    assert.equal(r.json.reason, 'OUT_OF_ORDER');
    assert.equal(r.json.nextQuestion.questionId, q0.questionId);
    // 잘못된 보기
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: 'o-nope', idempotencyKey: 'k-y' });
    assert.equal(r.json.reason, 'BAD_OPTION');
    // 형식 오류
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: 3, idempotencyKey: 'k-z' });
    assert.equal(r.status, 400);
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: null });
    assert.equal(r.status, 400);
    // 정상(오답 선택)
    const wrong = q0.options.find((o) => o.optionId !== q0.answerOptionId).optionId;
    const first = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: wrong, idempotencyKey: 'k0' });
    assert.equal(first.json.accepted, true);
    assert.equal(first.json.duplicate, false);
    assert.equal(first.json.nextIndex, 1);
    assert.equal(first.json.nextQuestion.questionId, q1.questionId);
    assert.deepEqual(findSecretKeys(first.json), []);
    // 같은 키 재전송 → 최초 결과 그대로, 중복 득점 없음
    const dup = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: wrong, idempotencyKey: 'k0' });
    assert.equal(dup.json.accepted, true);
    assert.equal(dup.json.duplicate, true);
    const strip = (x) => ({ ...x, duplicate: null, serverNow: null });
    assert.deepEqual(strip(dup.json), strip(first.json));
    // 같은 문항 다른 키(정답으로 바꾸기 시도) → OUT_OF_ORDER, 첫 답만 채점
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: q0.answerOptionId, idempotencyKey: 'k0-retry' });
    assert.equal(r.json.accepted, false);
    assert.equal(r.json.reason, 'OUT_OF_ORDER');
    assert.equal(serverRound(h.app, s.sessionId).progress[p.playerId].answers[q0.questionId].optionId, wrong);
    // 스킵
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q1.questionId, optionId: null, idempotencyKey: 'k1' });
    assert.equal(r.json.accepted, true);
    assert.equal(r.json.skippedCount, 1);
    assert.equal(r.json.answeredCount, 1);
    // 마감 시각(서버 수신 기준) 이후 거절
    const q2 = r.json.nextQuestion;
    h.clock.advance(15_000);
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q2.questionId, optionId: q2.options[0].optionId, idempotencyKey: 'k2' });
    assert.equal(r.json.accepted, false);
    assert.equal(r.json.reason, 'LOCKED');
    assert.equal(r.json.nextQuestion, null);
    // 마감 후 같은 키 재전송은 최초 수락 결과(정직한 응답)
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q0.questionId, optionId: wrong, idempotencyKey: 'k0' });
    assert.equal(r.json.accepted, true);
    assert.equal(r.json.duplicate, true);
    // 새 라운드 → 지난 라운드 ID는 STALE_ROUND
    await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/reveal`, { token: tt });
    const { rid: rid2 } = await h.startPlaying(tt, s.sessionId);
    assert.notEqual(rid2, rid);
    r = await answer(h, p.playerToken, { roundId: rid, questionId: q2.questionId, optionId: q2.options[0].optionId, idempotencyKey: 'k9' });
    assert.equal(r.json.reason, 'STALE_ROUND');
    r = await answer(h, p.playerToken, { roundId: 'r_unknown', questionId: q2.questionId, optionId: null, idempotencyKey: 'k10' });
    assert.equal(r.json.reason, 'STALE_ROUND');
  } finally {
    await h.close();
  }
});

test('RESULTS 전에는 참가자·프로젝터 응답 어디에도 정답·해설·점수가 없다(깊은 키 검사)', async () => {
  const h = await startApp();
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 15 });
    const p = (await h.join(s.joinCode)).json;
    const scan = async (label) => {
      const ps = await h.api('GET', '/api/play/state', { token: p.playerToken });
      const pj = await h.api('GET', '/api/projector/state', { token: s.projectorToken });
      assert.deepEqual(findSecretKeys(ps.json), [], `${label} player`);
      assert.deepEqual(findSecretKeys(pj.json), [], `${label} projector`);
      assert.equal(pj.json.results, null);
      const res = await h.api('GET', '/api/play/result', { token: p.playerToken });
      assert.equal(res.status === 409 || res.status === 404, true, `${label} result ${res.status}`);
      assert.deepEqual(findSecretKeys(res.json), [], `${label} result`);
      return { ps: ps.json, pj: pj.json };
    };
    await scan('lobby');
    await h.api('POST', `/api/sessions/${s.sessionId}/practice`, { token: tt, body: { on: true } });
    const lp = await scan('practice');
    assert.equal(lp.ps.practice.on, true);
    assert.ok(lp.ps.practice.question.options.length === 3);
    let r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds`, { token: tt });
    const rid = r.json.round.roundId;
    await scan('round-lobby');
    await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/start`, { token: tt });
    const cd = await scan('countdown');
    assert.equal(cd.ps.play, null);
    assert.equal(cd.ps.practice.on, false);
    h.clock.advance(3000);
    const pl = await scan('playing');
    assert.ok(pl.ps.play.question);
    const q = pl.ps.play.question;
    const a = await answer(h, p.playerToken, { roundId: rid, questionId: q.questionId, optionId: correctOption(h.app, s.sessionId, q.questionId), idempotencyKey: 'x1' });
    assert.deepEqual(findSecretKeys(a.json), []);
    h.clock.advance(15_000);
    await scan('locked');
    // 강사에게는 LOCKED 이후 결과
    const t = await h.api('GET', `/api/sessions/${s.sessionId}`, { token: tt });
    assert.equal(t.json.round.state, 'LOCKED');
    assert.ok(t.json.results);
    assert.equal(t.json.results.topScore, 1);
    // 공개 후에만
    await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/reveal`, { token: tt });
    const pj = await h.api('GET', '/api/projector/state', { token: s.projectorToken });
    assert.ok(pj.json.results);
    const mine = await h.api('GET', `/api/play/result?roundId=${rid}`, { token: p.playerToken });
    assert.equal(mine.status, 200);
    assert.equal(mine.json.score, 1);
    assert.equal(mine.json.answered, 1);
    assert.equal(mine.json.accuracy, 1);
  } finally {
    await h.close();
  }
});

test('공개: 공동 1위(동의자만), 소집단 숨김, 동의 철회 즉시 반영, 0점 라운드 승자 없음', async () => {
  const h = await startApp({ minGroupSize: 5 });
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 60 });
    const ps = [];
    for (let i = 0; i < 6; i++) ps.push((await h.join(s.joinCode, { alias: `참가자 ${i}`, showAlias: i !== 2 })).json);
    const { rid } = await h.startPlaying(tt, s.sessionId);
    await play(h, s.sessionId, ps[0], rid, ['right', 'right', 'wrong']);
    await play(h, s.sessionId, ps[1], rid, ['right', 'skip', 'right']);
    await play(h, s.sessionId, ps[2], rid, ['right', 'right']);
    await play(h, s.sessionId, ps[3], rid, ['right', 'wrong']);
    await play(h, s.sessionId, ps[4], rid, ['skip']);
    // ps[5] 무응답
    let r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/close`, { token: tt });
    assert.equal(r.json.round.state, 'LOCKED');
    r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/reveal`, { token: tt });
    const res = r.json.results;
    assert.equal(res.participants, 6);
    assert.equal(res.submittedPlayers, 5);
    assert.equal(res.topScore, 2);
    assert.deepEqual(res.coWinners, { aliases: ['참가자 0', '참가자 1'], hiddenCount: 1, none: false });
    assert.equal(res.suppressed, false);
    assert.deepEqual(res.distribution, [
      { score: 0, count: 2 },
      { score: 1, count: 1 },
      { score: 2, count: 3 },
    ]);
    assert.ok(res.byPrinciple.every((b) => typeof b.answered === 'number' && typeof b.unanswered === 'number'));
    assert.ok(res.confusing.length >= 1 && res.confusing.length <= 3);
    const pr = (await h.api('GET', '/api/play/result', { token: ps[2].playerToken })).json;
    assert.equal(pr.isCoWinner, true);
    const pr1 = (await h.api('GET', '/api/play/result', { token: ps[1].playerToken })).json;
    assert.equal(pr1.review.length, 1);
    assert.equal(pr1.review[0].yourOptionLabel, null);
    assert.ok(pr1.review[0].correctLabel && pr1.review[0].explanation);
    const pr3 = (await h.api('GET', '/api/play/result', { token: ps[3].playerToken })).json;
    assert.equal(pr3.isCoWinner, false);
    assert.equal(pr3.accuracy, 0.5);
    const pr5 = (await h.api('GET', '/api/play/result', { token: ps[5].playerToken })).json;
    assert.equal(pr5.accuracy, null);
    assert.equal(pr5.unanswered, pr5.total);
    // 동의 철회 → 프로젝터 공동 1위 목록에서 즉시 제외
    r = await h.api('POST', '/api/play/consent', { token: ps[0].playerToken, body: { showAlias: false } });
    assert.deepEqual(r.json, { showAlias: false });
    const pj = (await h.api('GET', '/api/projector/state', { token: s.projectorToken })).json;
    assert.deepEqual(pj.results.coWinners, { aliases: ['참가자 1'], hiddenCount: 2, none: false });
    assert.equal(JSON.stringify(pj).includes('참가자 0'), false);
    const me = (await h.api('GET', '/api/play/state', { token: ps[0].playerToken })).json;
    assert.equal(me.me.showAlias, false);

    // 0점 라운드
    const { rid: rid2 } = await h.startPlaying(tt, s.sessionId);
    await play(h, s.sessionId, ps[0], rid2, ['wrong', 'skip']);
    h.clock.advance(60_000);
    r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid2}/reveal`, { token: tt });
    assert.equal(r.json.results.topScore, 0);
    assert.deepEqual(r.json.results.coWinners, { aliases: [], hiddenCount: 0, none: true });
  } finally {
    await h.close();
  }
});

test('소집단(참가자 < minGroupSize): 분포·원칙별·헷갈린 문항 숨김', async () => {
  const h = await startApp({ minGroupSize: 5 });
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 15 });
    const a = (await h.join(s.joinCode)).json;
    await h.join(s.joinCode);
    const { rid } = await h.startPlaying(tt, s.sessionId);
    await play(h, s.sessionId, a, rid, ['right', 'wrong']);
    h.clock.advance(15_000);
    const r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/reveal`, { token: tt });
    const res = r.json.results;
    assert.equal(res.suppressed, true);
    assert.equal(res.participants, 2);
    assert.equal(res.distribution, null);
    assert.equal(res.byPrinciple, null);
    assert.equal(res.confusing, null);
    assert.ok(res.explanations.length > 0);
    const csv = await h.api('GET', `/api/sessions/${s.sessionId}/export.csv`, { token: tt });
    const rows = csv.text.replace(/^\uFEFF/, '').trim().split('\r\n').slice(2);
    assert.ok(rows.length > 0);
    assert.ok(rows.every((l) => l.endsWith(',,,,')));
  } finally {
    await h.close();
  }
});

test('취소: 결과 폐기(CANCELLED) 후 새 라운드는 새 ID, CSV는 익명 집계만', async () => {
  const h = await startApp({ minGroupSize: 1 });
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt, { durationSec: 15, minGroupSize: 1 });
    const a = (await h.join(s.joinCode, { alias: '고유별명 ZX' })).json;
    const { rid } = await h.startPlaying(tt, s.sessionId);
    await play(h, s.sessionId, a, rid, ['right', 'right']);
    let r = await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid}/cancel`, { token: tt, body: { reason: '재경기' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.round.state, 'CANCELLED');
    assert.deepEqual(r.json.round.cancelled, { reason: '재경기' });
    assert.equal(r.json.results, null);
    const st = (await h.api('GET', '/api/play/state', { token: a.playerToken })).json;
    assert.equal(st.round.state, 'CANCELLED');
    assert.equal((await h.api('GET', `/api/play/result?roundId=${rid}`, { token: a.playerToken })).status, 409);
    const { rid: rid2 } = await h.startPlaying(tt, s.sessionId);
    assert.notEqual(rid2, rid);
    await play(h, s.sessionId, a, rid2, ['right', 'wrong', 'skip']);
    h.clock.advance(15_000);
    await h.api('POST', `/api/sessions/${s.sessionId}/rounds/${rid2}/reveal`, { token: tt });
    const csv = await h.api('GET', `/api/sessions/${s.sessionId}/export.csv`, { token: tt });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    const lines = csv.text.replace(/^\uFEFF/, '').trim().split('\r\n');
    assert.match(lines[0], /^# .*익명 집계/);
    assert.equal(lines[1], 'roundId,mode,contentVersion,participants,suppressed,questionId,principleId,principle,prompt,answered,correct,skipped,rate');
    const body = lines.slice(1).join('\n');
    assert.equal(body.includes('고유별명'), false);
    assert.equal(body.includes(a.playerId), false);
    assert.equal(body.includes(rid), false); // 취소 라운드 제외
    const total = serverRound(h.app, s.sessionId).deck.questions.length;
    assert.equal(lines.length, 2 + total);
    const sums = lines.slice(2).map((l) => l.split(',')).reduce((acc, c) => [acc[0] + Number(c.at(-4) || 0), acc[1] + Number(c.at(-3) || 0), acc[2] + Number(c.at(-2) || 0)], [0, 0, 0]);
    assert.deepEqual(sums, [2, 1, 1]);
  } finally {
    await h.close();
  }
});

test('연습 문항: 미채점 즉시 피드백, 진행 중 차단; 개인 연습 덱', async () => {
  const h = await startApp();
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt);
    const p = (await h.join(s.joinCode)).json;
    let r = await h.api('POST', '/api/play/practice-answer', { token: p.playerToken, body: { optionId: 'x' } });
    assert.equal(r.status, 409);
    r = await h.api('POST', `/api/sessions/${s.sessionId}/practice`, { token: tt, body: { on: true } });
    const pq = r.json.practice.question;
    assert.ok(pq);
    assert.deepEqual(findSecretKeys(r.json.practice), []);
    r = await h.api('POST', '/api/play/practice-answer', { token: p.playerToken, body: { optionId: pq.options[0].optionId } });
    assert.equal(r.status, 200);
    assert.equal(typeof r.json.correct, 'boolean');
    assert.equal(r.json.scored, false);
    r = await h.api('POST', '/api/play/practice-answer', { token: p.playerToken, body: { optionId: 'nope' } });
    assert.equal(r.status, 400);
    const d = await h.api('GET', '/api/practice/deck?mode=attribute_rush&difficulty=easy', { token: p.playerToken });
    assert.equal(d.status, 200);
    assert.deepEqual(findSecretKeys(d.json), []);
    const dq = d.json.questions[0];
    r = await h.api('POST', '/api/practice/check', { token: p.playerToken, body: { deckId: d.json.deckId, questionId: dq.questionId, optionId: dq.options[1].optionId } });
    assert.equal(r.status, 200);
    assert.equal(typeof r.json.correct, 'boolean');
    assert.ok(dq.options.some((o) => o.optionId === r.json.answerOptionId));
    await h.startPlaying(tt, s.sessionId);
    assert.equal((await h.api('GET', '/api/practice/deck', { token: p.playerToken })).status, 403);
    r = await h.api('POST', '/api/practice/check', { token: p.playerToken, body: { deckId: d.json.deckId, questionId: dq.questionId, optionId: dq.options[1].optionId } });
    assert.equal(r.status, 403);
    r = await h.api('POST', `/api/sessions/${s.sessionId}/practice`, { token: tt, body: { on: true } });
    assert.equal(r.status, 409);
  } finally {
    await h.close();
  }
});

test('답변 요청 제한: 참가자별 초당 한도 초과 시 429', async () => {
  const h = await startApp({ rateLimits: { answerPerSec: 3 } });
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt);
    const p = (await h.join(s.joinCode)).json;
    const { rid } = await h.startPlaying(tt, s.sessionId);
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await answer(h, p.playerToken, { roundId: rid, questionId: 'q', optionId: null, idempotencyKey: `r${i}` })).status);
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  } finally {
    await h.close();
  }
});

test('참가 요청 제한: IP별 분당 한도', async () => {
  const h = await startApp({ rateLimits: { joinPerMin: 2 } });
  try {
    const tt = await h.teacher();
    const s = await h.newSession(tt);
    assert.equal((await h.join(s.joinCode)).status, 201);
    assert.equal((await h.join(s.joinCode)).status, 201);
    const r = await h.join(s.joinCode);
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'RATE_LIMITED');
  } finally {
    await h.close();
  }
});
