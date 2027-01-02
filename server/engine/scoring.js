// 채점·집계 (TRD §5.1 Results/PlayerResult, §6.10·6.11). 순수 함수 — 저장된 라운드 데이터에서 매번 계산한다.
// 동의 철회·별명 비공개는 읽을 때 반영되므로 즉시 적용된다.
//
// round = { roundId, mode, settings:{showRanking, minGroupSize,...}, deck:{questions:ServerQuestion[]},
//           participantIds:string[]|null, progress:{ [playerId]: { nextIndex, answers:{ [questionId]:{optionId, correct, at} } } } }
// players = { [playerId]: { alias, showAlias } }

export function correctLabelOf(q) {
  const o = q.options.find((x) => x.optionId === q.answerOptionId);
  return o ? o.label : '';
}

export function optionLabelOf(q, optionId) {
  if (optionId === null || optionId === undefined) return null;
  const o = q.options.find((x) => x.optionId === optionId);
  return o ? o.label : null;
}

/** 한 참가자의 점수 요약. */
export function playerStats(round, playerId) {
  const total = round.deck.questions.length;
  const prog = round.progress?.[playerId];
  let score = 0;
  let answered = 0;
  let skipped = 0;
  if (prog) {
    for (const a of Object.values(prog.answers)) {
      if (a.optionId === null) skipped++;
      else {
        answered++;
        if (a.correct) score++;
      }
    }
  }
  const unanswered = total - answered - skipped;
  return {
    score,
    answered,
    skipped,
    unanswered,
    total,
    accuracy: answered > 0 ? score / answered : null,
    nextIndex: prog ? prog.nextIndex : 0,
  };
}

/** 라운드 참가자 ID 목록: 마감 시 고정된 목록, 그 전에는 현재 세션 참가자 전원. */
export function participantIdsOf(round, players) {
  if (Array.isArray(round.participantIds)) return round.participantIds;
  const ids = new Set(Object.keys(players || {}));
  for (const id of Object.keys(round.progress || {})) ids.add(id);
  return [...ids];
}

function topScoreOf(round, ids) {
  let top = 0;
  for (const id of ids) top = Math.max(top, playerStats(round, id).score);
  return top;
}

/**
 * 교실 결과. principleTitle(id) → 짧은 원칙명.
 * 소집단(participants < minGroupSize): 분포·원칙별·헷갈린 문항을 null로 숨기고 suppressed:true.
 * (공동 1위는 동의한 별명만 노출되므로 소집단에서도 유지 — 보고서 참고)
 */
export function computeResults(round, players, { principleTitle = (id) => id, minGroupSize } = {}) {
  const questions = round.deck.questions;
  const ids = participantIdsOf(round, players);
  const participants = ids.length;
  const minGroup = round.settings?.minGroupSize ?? minGroupSize ?? 5;
  const suppressed = participants < minGroup;
  const showRanking = round.settings?.showRanking !== false;

  let submittedPlayers = 0;
  const scoreCounts = new Map();
  const stats = new Map();
  for (const id of ids) {
    const st = playerStats(round, id);
    stats.set(id, st);
    if (st.answered + st.skipped > 0) submittedPlayers++;
    scoreCounts.set(st.score, (scoreCounts.get(st.score) || 0) + 1);
  }
  const topScore = topScoreOf(round, ids);

  // 공동 1위
  const coWinners = { aliases: [], hiddenCount: 0, none: topScore === 0 };
  if (topScore > 0) {
    const tied = ids.filter((id) => stats.get(id).score === topScore);
    for (const id of tied) {
      const p = players?.[id];
      if (showRanking && p && p.showAlias === true) coWinners.aliases.push(p.alias);
      else coWinners.hiddenCount++;
    }
    coWinners.aliases.sort((a, b) => a.localeCompare(b, 'ko'));
  }

  // 문항별 집계
  const perQ = questions.map((q) => ({ q, answered: 0, correct: 0, skipped: 0 }));
  const byQid = new Map(perQ.map((x) => [x.q.questionId, x]));
  for (const id of ids) {
    const prog = round.progress?.[id];
    if (!prog) continue;
    for (const [qid, a] of Object.entries(prog.answers)) {
      const row = byQid.get(qid);
      if (!row) continue;
      if (a.optionId === null) row.skipped++;
      else {
        row.answered++;
        if (a.correct) row.correct++;
      }
    }
  }

  let distribution = null;
  let byPrinciple = null;
  let confusing = null;
  if (!suppressed) {
    distribution = [...scoreCounts.entries()].sort((a, b) => a[0] - b[0]).map(([score, count]) => ({ score, count }));
    const pmap = new Map();
    for (const row of perQ) {
      const pid = row.q.principleId;
      if (!pmap.has(pid)) pmap.set(pid, { principleId: pid, shortTitle: principleTitle(pid), correct: 0, answered: 0, asked: 0 });
      const p = pmap.get(pid);
      p.correct += row.correct;
      p.answered += row.answered;
      p.asked += 1;
    }
    byPrinciple = [...pmap.values()].map((p) => ({
      principleId: p.principleId,
      shortTitle: p.shortTitle,
      correct: p.correct,
      answered: p.answered,
      unanswered: p.asked * participants - p.answered, // 스킵 + 미도달
      rate: p.answered > 0 ? p.correct / p.answered : null,
    }));
    confusing = perQ
      .filter((r) => r.answered >= 1 && r.answered - r.correct > 0)
      .map((r) => ({ r, wrongRate: (r.answered - r.correct) / r.answered }))
      .sort((a, b) => b.wrongRate - a.wrongRate || b.r.answered - a.r.answered || a.r.q.index - b.r.q.index)
      .slice(0, 3)
      .map(({ r, wrongRate }) => ({
        questionId: r.q.questionId,
        prompt: r.q.prompt,
        correctLabel: correctLabelOf(r.q),
        wrongRate,
        answered: r.answered,
      }));
  }

  const explanations = questions.map((q) => ({
    questionId: q.questionId,
    prompt: q.prompt,
    correctLabel: correctLabelOf(q),
    explanation: q.explanation ?? '',
  }));

  return {
    roundId: round.roundId,
    mode: round.mode,
    participants,
    submittedPlayers,
    topScore,
    coWinners,
    suppressed,
    distribution,
    byPrinciple,
    confusing,
    explanations,
  };
}

/** 개인 결과 (본인만). */
export function computePlayerResult(round, players, playerId, { principleTitle = (id) => id } = {}) {
  const st = playerStats(round, playerId);
  const ids = participantIdsOf(round, players);
  const top = topScoreOf(round, ids);
  const prog = round.progress?.[playerId];
  const review = [];
  const bp = new Map();
  for (const q of round.deck.questions) {
    const a = prog?.answers?.[q.questionId];
    if (!bp.has(q.principleId)) bp.set(q.principleId, { principleId: q.principleId, shortTitle: principleTitle(q.principleId), correct: 0, asked: 0 });
    const b = bp.get(q.principleId);
    b.asked++;
    if (a && a.correct) b.correct++;
    if (a && !a.correct) {
      review.push({
        questionId: q.questionId,
        prompt: q.prompt,
        yourOptionLabel: optionLabelOf(q, a.optionId),
        correctLabel: correctLabelOf(q),
        explanation: q.explanation ?? '',
        principleId: q.principleId,
      });
    }
  }
  return {
    roundId: round.roundId,
    mode: round.mode,
    score: st.score,
    answered: st.answered,
    skipped: st.skipped,
    unanswered: st.unanswered,
    total: st.total,
    accuracy: st.accuracy,
    isCoWinner: top > 0 && st.score === top && ids.includes(playerId),
    review,
    byPrinciple: [...bp.values()],
  };
}

/** 실시간 진행(정답 정보 없음). */
export function liveCounts(round, players) {
  const total = round.deck.questions.length;
  let answeredPlayers = 0;
  let finishedPlayers = 0;
  let totalAnswers = 0;
  for (const prog of Object.values(round.progress || {})) {
    const n = Object.keys(prog.answers).length;
    if (n > 0) answeredPlayers++;
    if (prog.nextIndex >= total) finishedPlayers++;
    totalAnswers += n;
  }
  return { answeredPlayers, finishedPlayers, totalAnswers };
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // 수식 주입 방지
  if (/[",\r\n']/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/**
 * 익명 집계 CSV: 라운드×문항. 개인 행·별명·playerId 없음.
 * 참가자 < minGroupSize인 라운드는 수치 칸을 비운다.
 */
export function exportCsv(session, { principleTitle = (id) => id } = {}) {
  const lines = [];
  lines.push('# SAFETY BLITZ 60 익명 집계(라운드×문항). 개인별 응답·별명·참가자 ID는 포함하지 않음. 참가자가 최소 집단 기준 미만인 라운드는 수치를 비움.');
  lines.push(['roundId', 'mode', 'contentVersion', 'participants', 'suppressed', 'questionId', 'principleId', 'principle', 'prompt', 'answered', 'correct', 'skipped', 'rate'].join(','));
  for (const round of session.rounds) {
    if (!['LOCKED', 'RESULTS'].includes(round.state)) continue;
    const ids = participantIdsOf(round, session.players);
    const participants = ids.length;
    const suppressed = participants < (round.settings?.minGroupSize ?? 5);
    const agg = new Map(round.deck.questions.map((q) => [q.questionId, { answered: 0, correct: 0, skipped: 0 }]));
    for (const id of ids) {
      const prog = round.progress?.[id];
      if (!prog) continue;
      for (const [qid, a] of Object.entries(prog.answers)) {
        const r = agg.get(qid);
        if (!r) continue;
        if (a.optionId === null) r.skipped++;
        else {
          r.answered++;
          if (a.correct) r.correct++;
        }
      }
    }
    for (const q of round.deck.questions) {
      const r = agg.get(q.questionId);
      const rate = r.answered > 0 ? (r.correct / r.answered).toFixed(3) : '';
      lines.push(
        [
          round.roundId,
          round.mode,
          round.contentVersion,
          participants,
          suppressed ? 'true' : 'false',
          q.questionId,
          q.principleId,
          principleTitle(q.principleId),
          q.prompt,
          suppressed ? '' : r.answered,
          suppressed ? '' : r.correct,
          suppressed ? '' : r.skipped,
          suppressed ? '' : rate,
        ]
          .map(csvCell)
          .join(','),
      );
    }
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
