import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createManualClock, SYNTHETIC_DIR } from '../http/helpers.js';
import { loadContent } from '../../server/content/loader.js';
import * as deckApi from '../../server/engine/deck.js';
import { createSessionManager, advance, aliasProblem, normalizeAlias, autoAlias, JOIN_CODE_RE, COUNTDOWN_MS } from '../../server/engine/session.js';
import { createMemoryStore, createFileStore } from '../../server/store/index.js';
import { createTokenService, constantTimeEqual } from '../../server/auth.js';
import { createRateLimiter } from '../../server/ratelimit.js';

const bundle = loadContent({ dir: SYNTHETIC_DIR, releaseProfile: 'preview' });

function setup(opts = {}) {
  const clock = createManualClock();
  const store = opts.store || createMemoryStore();
  const config = { minGroupSize: 5, releaseProfile: 'preview', liveCoalesceMs: 5, sessionTtlMs: 12 * 3600_000 };
  const tokens = createTokenService({ secret: 'unit-test-secret', clock, ttlMs: 3600_000, teacherKey: 'k'.repeat(24) });
  const m = createSessionManager({ store, bundle, deckApi, clock, config, tokens });
  return { clock, store, m, tokens };
}

function answerAll(m, s, pid, pick) {
  let st = m.playerView(s, pid);
  let i = 0;
  const round = s.rounds.at(-1);
  while (st.play && st.play.question) {
    const q = round.deck.questions.find((x) => x.questionId === st.play.question.questionId);
    const optionId = pick(q, i);
    const a = m.answer(s, pid, { roundId: round.roundId, questionId: q.questionId, optionId, idempotencyKey: `k${i}` });
    assert.equal(a.accepted, true);
    i++;
    st = m.playerView(s, pid);
  }
  return i;
}

test('별명 규칙: 12자 이하, 글자·숫자·한글·공백만, 자동 별명 형식', () => {
  assert.equal(aliasProblem(normalizeAlias('  안전  지킴이 7 ')), null);
  assert.equal(normalizeAlias('  안전  지킴이 7 '), '안전 지킴이 7');
  assert.ok(aliasProblem('가나다라마바사아자차카타파'));
  assert.ok(aliasProblem('hello!'));
  assert.ok(aliasProblem('<b>x</b>'));
  assert.equal(aliasProblem('ABC 123'), null);
  const a = autoAlias(new Set());
  assert.match(a, /^\S+ \d{2}$/);
});

test('상태기계: LOBBY→COUNTDOWN→PLAYING→LOCKED→RESULTS, 서버 시계 지연 평가', () => {
  const { clock, m } = setup();
  const s = m.createSession({ durationSec: 15 });
  assert.match(s.joinCode, JOIN_CODE_RE);
  m.createRound(s);
  const r = s.rounds[0];
  assert.equal(r.state, 'LOBBY');
  m.startRound(s, r.roundId);
  assert.equal(r.state, 'COUNTDOWN');
  assert.equal(r.startAt, clock.now() + COUNTDOWN_MS);
  assert.equal(r.endAt, r.startAt + 15_000);
  // 타이머 없이도 읽을 때 전환
  const t0 = clock.now();
  assert.equal(advance(s, t0 + 2999), false);
  assert.equal(advance(s, t0 + 3000), true);
  assert.equal(r.state, 'PLAYING');
  assert.equal(advance(s, t0 + 3000 + 15_000), true);
  assert.equal(r.state, 'LOCKED');
  assert.equal(r.lockedAt, r.endAt);
  m.revealRound(s, r.roundId);
  assert.equal(r.state, 'RESULTS');
});

test('타이머 보조: 시계 진행만으로 PLAYING·LOCKED 전환되고 버전 증가', () => {
  const { clock, m } = setup();
  const s = m.createSession({ durationSec: 15 });
  m.createRound(s);
  m.startRound(s, s.currentRoundId);
  const v = s.version;
  clock.advance(3000);
  assert.equal(s.rounds[0].state, 'PLAYING');
  assert.ok(s.version > v);
  clock.advance(15_000);
  assert.equal(s.rounds[0].state, 'LOCKED');
});

test('한 세션에 활성 라운드 1개, 설정은 다음 라운드부터', () => {
  const { clock, m } = setup();
  const s = m.createSession({ durationSec: 30 });
  m.createRound(s);
  assert.throws(() => m.createRound(s), { code: 'ROUND_ACTIVE' });
  m.startRound(s, s.currentRoundId);
  m.patchSettings(s, { durationSec: 90, mode: 'attribute_rush' });
  const r = s.rounds[0];
  assert.equal(r.settings.durationSec, 30);
  assert.equal(r.endAt - r.startAt, 30_000);
  assert.equal(r.mode, 'principle_match');
  clock.advance(33_000);
  assert.equal(m.get(s.sessionId).rounds[0].state, 'LOCKED');
  assert.throws(() => m.createRound(s), { code: 'ROUND_ACTIVE' }); // LOCKED도 활성
  m.revealRound(s, r.roundId);
  m.createRound(s);
  assert.equal(s.rounds[1].settings.durationSec, 90);
  assert.equal(s.rounds[1].mode, 'attribute_rush');
  assert.notEqual(s.rounds[1].roundId, r.roundId);
});

test('설정 검증: 범위·알 수 없는 키·빈 필터·기관 기준 미만 minGroupSize 거절', () => {
  const { m } = setup();
  const s = m.createSession();
  assert.throws(() => m.patchSettings(s, { durationSec: 10 }), { code: 'BAD_SETTINGS' });
  assert.throws(() => m.patchSettings(s, { durationSec: 301 }), { code: 'BAD_SETTINGS' });
  assert.throws(() => m.patchSettings(s, { foo: 1 }), { code: 'BAD_SETTINGS' });
  assert.throws(() => m.patchSettings(s, { mode: 'nope' }), { code: 'BAD_SETTINGS' });
  assert.throws(() => m.patchSettings(s, { minGroupSize: 2 }), { code: 'BAD_SETTINGS' });
  assert.throws(() => m.patchSettings(s, { filters: { principleIds: ['XX'] } }), (e) => e.status === 400);
  m.patchSettings(s, { filters: { principleIds: ['RC'] }, mode: 'attribute_rush', minGroupSize: 8 });
  assert.deepEqual(s.settings.filters, { principleIds: ['RC'] });
});

test('close는 즉시 LOCKED, cancel은 결과 폐기 후 새 라운드 가능', () => {
  const { clock, m } = setup();
  const s = m.createSession({ durationSec: 60 });
  const j = m.join({ joinCode: s.joinCode, showAlias: true });
  m.createRound(s);
  m.startRound(s, s.currentRoundId);
  clock.advance(3000);
  answerAll(m, s, j.playerId, (q, i) => (i < 2 ? q.answerOptionId : null));
  m.closeRound(s, s.currentRoundId);
  const r = s.rounds[0];
  assert.equal(r.state, 'LOCKED');
  assert.equal(r.endAt, clock.now());
  assert.deepEqual(r.participantIds, [j.playerId]);
  m.cancelRound(s, r.roundId, '네트워크 문제');
  assert.equal(r.state, 'CANCELLED');
  assert.deepEqual(r.progress, {});
  assert.equal(m.teacherView(s, 'http://x').results, null);
  m.createRound(s);
  assert.equal(s.rounds.length, 2);
});

test('연습 문항: 라운드 진행 중엔 열 수 없고 시작 시 자동 해제, 미채점 피드백', () => {
  const { clock, m } = setup();
  const s = m.createSession();
  const j = m.join({ joinCode: s.joinCode, showAlias: false });
  m.setPractice(s, true);
  const pq = s.practice.question;
  const fb = m.practiceAnswer(s, j.playerId, pq.answerOptionId);
  assert.equal(fb.correct, true);
  assert.equal(fb.scored, false);
  m.createRound(s);
  m.startRound(s, s.currentRoundId);
  assert.equal(s.practice.on, false);
  assert.throws(() => m.practiceAnswer(s, j.playerId, pq.answerOptionId), { code: 'PRACTICE_OFF' });
  assert.throws(() => m.setPractice(s, true), { code: 'ROUND_STATE' });
  clock.advance(3000);
  assert.throws(() => m.personalPracticeDeck(s, j.playerId, {}), { code: 'PRACTICE_BLOCKED' });
});

test('세션 종료: epoch 증가로 토큰 무효, 만료 시 자동 종료', () => {
  const { clock, m, tokens } = setup();
  const s = m.createSession();
  const j = m.join({ joinCode: s.joinCode });
  assert.ok(tokens.verify(j.playerToken, (sid) => m.epochOf(sid)));
  m.endSession(s);
  assert.equal(s.state, 'ENDED');
  assert.equal(tokens.verify(j.playerToken, (sid) => m.epochOf(sid)), null);
  assert.equal(m.findByJoinCode(s.joinCode), null);
  const s2 = m.createSession();
  clock.advance(12 * 3600_000);
  assert.equal(m.get(s2.sessionId).state, 'ENDED');
});

test('토큰: 변조·만료·역할 위조 거절, 상수 시간 비교', () => {
  const clock = createManualClock();
  const ts = createTokenService({ secret: 's1', clock, ttlMs: 1000, teacherKey: 'a'.repeat(24) });
  const { token } = ts.issue({ role: 'player', sessionId: 's_x', subjectId: 'p_y', epoch: 3 });
  assert.ok(ts.verify(token, () => 3));
  assert.equal(ts.verify(token, () => 4), null);
  assert.equal(ts.verify(token.replace('player.', 'teacher.'), () => 3), null);
  assert.equal(ts.verify(token.slice(0, -2) + 'AA', () => 3), null);
  const other = createTokenService({ secret: 's2', clock, ttlMs: 1000, teacherKey: 'a'.repeat(24) });
  assert.equal(other.verify(token, () => 3), null);
  clock.advance(1001);
  assert.equal(ts.verify(token, () => 3), null);
  // 강사 키가 바뀌면 강사 토큰 무효
  const t1 = ts.issue({ role: 'teacher', sessionId: 'all', subjectId: 'teacher' }).token;
  const ts2 = createTokenService({ secret: 's1', clock, ttlMs: 1000, teacherKey: 'b'.repeat(24) });
  assert.ok(ts.verify(t1, () => null));
  assert.equal(ts2.verify(t1, () => null), null);
  assert.equal(constantTimeEqual('abc', 'abc'), true);
  assert.equal(constantTimeEqual('abc', 'abd'), false);
  assert.equal(constantTimeEqual('abc', 'abcd'), false);
});

test('요청 제한: 토큰 버킷 소진 후 거절, 시간 경과 시 보충', () => {
  const clock = createManualClock();
  const rl = createRateLimiter({ clock });
  rl.define('x', { capacity: 3, windowMs: 60_000 });
  assert.ok(rl.take('x', 'ip').ok);
  assert.ok(rl.take('x', 'ip').ok);
  assert.ok(rl.take('x', 'ip').ok);
  const no = rl.take('x', 'ip');
  assert.equal(no.ok, false);
  assert.ok(no.retryAfterSec >= 1);
  assert.ok(rl.take('x', 'other').ok);
  clock.advance(20_000);
  assert.ok(rl.take('x', 'ip').ok);
});

test('파일 저장소: 원자적 기록(임시 파일+rename), 재시작 시 복원, 손상 파일 격리', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blitz-store-'));
  const dataFile = path.join(dir, 'state.json');
  const st = createFileStore({ dataFile, logger: { error() {} } });
  const { m } = setup({ store: st });
  const s = m.createSession({ durationSec: 20 });
  m.join({ joinCode: s.joinCode, alias: '테스트' });
  await st.flush();
  const mode = fs.statSync(dataFile).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp-')), []);
  const st2 = createFileStore({ dataFile, logger: { error() {} } });
  const back = st2.get(s.sessionId);
  assert.equal(back.joinCode, s.joinCode);
  assert.equal(Object.values(back.players)[0].alias, '테스트');
  assert.equal(st2.findByJoinCode(s.joinCode).sessionId, s.sessionId);
  fs.writeFileSync(dataFile, '{broken');
  const st3 = createFileStore({ dataFile, logger: { error() {} } });
  assert.deepEqual(st3.list(), []);
  assert.ok(fs.readdirSync(dir).some((f) => f.includes('.corrupt-')));
  await st.close();
  await st2.close();
  await st3.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('파일 저장소 저널: 스냅샷 이후 수락된 답은 강제 종료 후에도 재적용된다', async () => {
  const { applyAnswerRecord } = await import('../../server/engine/session.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blitz-journal-'));
  const dataFile = path.join(dir, 'state.json');
  const st = createFileStore({ dataFile, applyRecord: applyAnswerRecord, logger: { error() {} } });
  const { clock, m } = setup({ store: st });
  const s = m.createSession({ durationSec: 60 });
  const j = m.join({ joinCode: s.joinCode });
  m.createRound(s);
  m.startRound(s, s.currentRoundId);
  clock.advance(3000);
  await st.flush(); // 스냅샷: 답 0개
  const r = s.rounds[0];
  for (let i = 0; i < 3; i++) {
    const q = r.deck.questions[i];
    const a = m.answer(s, j.playerId, { roundId: r.roundId, questionId: q.questionId, optionId: i === 1 ? null : q.answerOptionId, idempotencyKey: `j${i}` });
    assert.equal(a.accepted, true);
  }
  // 스냅샷을 쓰기 전에 "재시작": 새 저장소가 저널을 재적용
  const st2 = createFileStore({ dataFile, applyRecord: applyAnswerRecord, logger: { error() {} } });
  assert.equal(st2.replayedOnLoad, 3);
  const back = st2.get(s.sessionId).rounds[0].progress[j.playerId];
  assert.equal(back.nextIndex, 3);
  assert.equal(Object.values(back.answers).filter((x) => x.correct).length, 2);
  assert.ok(back.idem.j2);
  // 재적용은 중복되지 않는다(같은 파일로 한 번 더)
  await st2.flush();
  const st3 = createFileStore({ dataFile, applyRecord: applyAnswerRecord, logger: { error() {} } });
  assert.equal(st3.get(s.sessionId).rounds[0].progress[j.playerId].nextIndex, 3);
  await st.close();
  await st2.close();
  await st3.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
