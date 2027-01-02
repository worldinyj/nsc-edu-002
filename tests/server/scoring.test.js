import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeResults, computePlayerResult, playerStats, exportCsv, liveCounts } from '../../server/engine/scoring.js';

// 합성 라운드: 4문항, 원칙 A·B
function q(i, principleId) {
  return {
    questionId: `q${i}`,
    index: i,
    mode: 'principle_match',
    prompt: `문항 ${i}`,
    options: [
      { optionId: `a${i}`, label: `정답 ${i}` },
      { optionId: `b${i}`, label: `오답 ${i}` },
      { optionId: `c${i}`, label: `오답2 ${i}` },
    ],
    answerOptionId: `a${i}`,
    principleId,
    explanation: `해설 ${i}`,
  };
}
const QUESTIONS = [q(0, 'PA'), q(1, 'PA'), q(2, 'QA'), q(3, 'QA')];

// answers: { pid: ['a'|'b'|null, ...] } 순서대로
function makeRound(answers, settings = {}) {
  const progress = {};
  for (const [pid, list] of Object.entries(answers)) {
    const ans = {};
    list.forEach((v, i) => {
      const optionId = v === null ? null : `${v}${i}`;
      ans[`q${i}`] = { optionId, correct: optionId === `a${i}`, at: 1 };
    });
    progress[pid] = { nextIndex: list.length, answers: ans, idem: {} };
  }
  return {
    roundId: 'r1',
    mode: 'principle_match',
    settings: { showRanking: true, minGroupSize: 5, ...settings },
    deck: { questions: QUESTIONS },
    participantIds: null,
    progress,
  };
}
function players(n, showAlias = true) {
  const out = {};
  for (let i = 1; i <= n; i++) out[`p${i}`] = { alias: `별명${i}`, showAlias, joinedAt: 0 };
  return out;
}
const title = (id) => ({ PA: '개인 책임', QA: '질문 태도' })[id];

test('playerStats: 점수·응답·스킵·미응답·정확도', () => {
  const r = makeRound({ p1: ['a', 'b', null] });
  assert.deepEqual(playerStats(r, 'p1'), { score: 1, answered: 2, skipped: 1, unanswered: 1, total: 4, accuracy: 0.5, nextIndex: 3 });
});

test('정확도: 응답 없으면 null (스킵만 한 경우 포함)', () => {
  const r = makeRound({ p1: [null, null] });
  assert.equal(playerStats(r, 'p1').accuracy, null);
  assert.equal(playerStats(r, 'nobody').accuracy, null);
  assert.equal(playerStats(r, 'nobody').unanswered, 4);
});

test('공동 1위: 동점자 전원, 별명은 동의자만, 나머지는 hiddenCount', () => {
  const ps = players(6);
  ps.p2.showAlias = false;
  const r = makeRound({ p1: ['a', 'a', 'b'], p2: ['a', 'a'], p3: ['a', 'a', 'a'], p4: ['a', 'a', 'a'], p5: ['b'], p6: [] });
  const res = computeResults(r, ps, { principleTitle: title });
  assert.equal(res.topScore, 3);
  assert.deepEqual(res.coWinners, { aliases: ['별명3', '별명4'], hiddenCount: 0, none: false });
  // p1·p2는 2점 → 공동 1위 아님
  const r2 = makeRound({ p1: ['a', 'a'], p2: ['a', 'a'], p3: ['a'], p4: [], p5: [], p6: [] });
  const res2 = computeResults(r2, ps, { principleTitle: title });
  assert.deepEqual(res2.coWinners, { aliases: ['별명1'], hiddenCount: 1, none: false });
});

test('전원 0점/무응답: 승자 없음(none:true)', () => {
  const r = makeRound({ p1: ['b', 'b'], p2: [null], p3: [], p4: [], p5: [] });
  const res = computeResults(r, players(5));
  assert.equal(res.topScore, 0);
  assert.deepEqual(res.coWinners, { aliases: [], hiddenCount: 0, none: true });
  assert.equal(computePlayerResult(r, players(5), 'p1').isCoWinner, false);
});

test('showRanking:false면 별명 공개 없음(인원만)', () => {
  const r = makeRound({ p1: ['a'], p2: ['a'], p3: [], p4: [], p5: [] }, { showRanking: false });
  const res = computeResults(r, players(5));
  assert.deepEqual(res.coWinners, { aliases: [], hiddenCount: 2, none: false });
});

test('동의 철회: 읽을 때 반영되어 별명이 즉시 빠진다', () => {
  const ps = players(5);
  const r = makeRound({ p1: ['a'], p2: ['a'], p3: [], p4: [], p5: [] });
  assert.deepEqual(computeResults(r, ps).coWinners.aliases, ['별명1', '별명2']);
  ps.p1.showAlias = false;
  assert.deepEqual(computeResults(r, ps).coWinners, { aliases: ['별명2'], hiddenCount: 1, none: false });
});

test('분포·원칙별(분모·미응답)·헷갈린 문항', () => {
  const r = makeRound({ p1: ['a', 'b', 'a', 'a'], p2: ['a', 'b', 'b'], p3: ['b', null], p4: ['a'], p5: [] });
  const res = computeResults(r, players(5), { principleTitle: title });
  assert.equal(res.participants, 5);
  assert.equal(res.submittedPlayers, 4);
  assert.equal(res.suppressed, false);
  assert.deepEqual(res.distribution, [
    { score: 0, count: 2 },
    { score: 1, count: 2 },
    { score: 3, count: 1 },
  ]);
  const pa = res.byPrinciple.find((x) => x.principleId === 'PA');
  // PA: q0 응답 4(정답 3), q1 응답 2(정답 0), 스킵 1 → answered 6, correct 3, unanswered = 2*5-6 = 4
  assert.deepEqual(pa, { principleId: 'PA', shortTitle: '개인 책임', correct: 3, answered: 6, unanswered: 4, rate: 0.5 });
  const qa = res.byPrinciple.find((x) => x.principleId === 'QA');
  assert.deepEqual(qa, { principleId: 'QA', shortTitle: '질문 태도', correct: 2, answered: 3, unanswered: 7, rate: 2 / 3 });
  assert.deepEqual(
    res.confusing.map((c) => [c.questionId, c.wrongRate, c.answered]),
    [
      ['q1', 1, 2],
      ['q2', 0.5, 2],
      ['q0', 0.25, 4],
    ],
  );
  assert.equal(res.confusing[0].correctLabel, '정답 1');
  assert.equal(res.explanations.length, 4);
  assert.equal(res.explanations[0].explanation, '해설 0');
});

test('소집단(participants < minGroupSize): 분포·원칙별·헷갈린 문항 숨김', () => {
  const r = makeRound({ p1: ['a', 'b'], p2: ['b'] });
  const res = computeResults(r, players(2));
  assert.equal(res.suppressed, true);
  assert.equal(res.distribution, null);
  assert.equal(res.byPrinciple, null);
  assert.equal(res.confusing, null);
  assert.equal(res.participants, 2);
  assert.equal(res.explanations.length, 4);
});

test('개인 결과: 오답·스킵 복습, 원칙별, 공동 1위 여부', () => {
  const r = makeRound({ p1: ['a', 'b', null], p2: ['b'] });
  const pr = computePlayerResult(r, players(2), 'p1', { principleTitle: title });
  assert.equal(pr.score, 1);
  assert.equal(pr.isCoWinner, true);
  assert.deepEqual(
    pr.review.map((x) => [x.questionId, x.yourOptionLabel, x.correctLabel, x.explanation]),
    [
      ['q1', '오답 1', '정답 1', '해설 1'],
      ['q2', null, '정답 2', '해설 2'],
    ],
  );
  assert.deepEqual(pr.byPrinciple, [
    { principleId: 'PA', shortTitle: '개인 책임', correct: 1, asked: 2 },
    { principleId: 'QA', shortTitle: '질문 태도', correct: 0, asked: 2 },
  ]);
  assert.equal(computePlayerResult(r, players(2), 'p2').isCoWinner, false);
});

test('liveCounts에는 정답 정보가 없다', () => {
  const r = makeRound({ p1: ['a', 'b', 'a', 'a'], p2: ['b'] });
  assert.deepEqual(liveCounts(r, players(2)), { answeredPlayers: 2, finishedPlayers: 1, totalAnswers: 5 });
});

test('CSV: 익명 집계, 주석 헤더, 소집단 빈칸, 별명·ID 없음', () => {
  const big = { ...makeRound({ p1: ['a', 'b'], p2: ['a'], p3: [], p4: [], p5: [] }), state: 'RESULTS', contentVersion: 'v1' };
  const small = { ...makeRound({ p1: ['=cmd'] }), roundId: 'r2', state: 'LOCKED', contentVersion: 'v1', participantIds: ['p1'] };
  const csv = exportCsv({ rounds: [big, small], players: players(5) });
  const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.match(lines[0], /^# .*익명 집계/);
  assert.equal(lines.length, 2 + 4 + 4);
  assert.doesNotMatch(lines.slice(1).join('\n'), /별명|p1|p2|alias|playerId/);
  const r1q0 = lines.find((l) => l.startsWith('r1,') && l.includes(',q0,'));
  assert.match(r1q0, /,2,2,0,1\.000$/);
  const r2q0 = lines.find((l) => l.startsWith('r2,') && l.includes(',q0,'));
  assert.match(r2q0, /,true,q0,.*,,,,$/);
});
