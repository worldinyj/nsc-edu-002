// 세션·라운드 상태기계 (TRD §4, §6.2~6.4) — 트랙 C
// - 전환은 서버 시계로 "읽을 때마다" 평가(lazy) + 시각 도달 시 타이머가 보조로 깨운다.
// - 세션은 순수 JSON(저장소 스냅샷 그대로). 라운드 덱(정답 포함)은 스냅샷에 서버 전용으로 저장한다
//   (재시작 후 콘텐츠가 바뀌어도 진행 중 라운드의 덱이 고정되도록).
import { randomBytes, randomInt } from 'node:crypto';
import { computeResults, computePlayerResult, liveCounts, correctLabelOf, playerStats, exportCsv } from './scoring.js';

export const ROUND_STATES = Object.freeze(['DRAFT', 'LOBBY', 'COUNTDOWN', 'PLAYING', 'LOCKED', 'RESULTS', 'CANCELLED']);
export const ACTIVE_ROUND_STATES = Object.freeze(['DRAFT', 'LOBBY', 'COUNTDOWN', 'PLAYING', 'LOCKED']);
export const COUNTDOWN_MS = 3000;
export const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const JOIN_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
export const MAX_PLAYERS = 500;
export const ALIAS_MAX = 12;
const ALIAS_RE = /^[\p{L}\p{N} ]+$/u;
const IDEM_RE = /^[A-Za-z0-9_\-:.]{1,64}$/;
const ID_RE = /^[A-Za-z0-9_\-]{1,64}$/;

const ADJECTIVES = ['푸른', '맑은', '밝은', '붉은', '은빛', '초록', '노란', '하얀', '고요한', '힘찬', '빠른', '단단한', '따뜻한', '반짝', '새벽', '느긋한'];
const NOUNS = ['별', '달', '해', '바다', '숲', '강', '구름', '바람', '산', '나무', '하늘', '파도', '등대', '솔', '새싹', '여울'];

export class EngineError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.status = status;
  }
}

const rid = (prefix) => prefix + randomBytes(9).toString('base64url');

export function generateJoinCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)];
  return s;
}

export function normalizeAlias(raw) {
  if (typeof raw !== 'string') return null;
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** 직접 입력 별명 검사: 1..12자, 문자·숫자·한글·공백만. 오류 메시지 또는 null. */
export function aliasProblem(alias) {
  if (!alias) return '별명이 비어 있습니다.';
  if ([...alias].length > ALIAS_MAX) return `별명은 ${ALIAS_MAX}자 이하로 입력해 주세요.`;
  if (!ALIAS_RE.test(alias)) return '별명에는 글자·숫자·공백만 쓸 수 있습니다.';
  return null;
}

export function autoAlias(taken) {
  const has = (a) => taken.has(a.toLowerCase());
  for (let i = 0; i < 60; i++) {
    const a = `${ADJECTIVES[randomInt(ADJECTIVES.length)]}${NOUNS[randomInt(NOUNS.length)]} ${String(randomInt(100)).padStart(2, '0')}`;
    if (!has(a)) return a;
  }
  for (const adj of ADJECTIVES)
    for (const n of NOUNS)
      for (let d = 0; d < 100; d++) {
        const a = `${adj}${n} ${String(d).padStart(2, '0')}`;
        if (!has(a)) return a;
      }
  throw new EngineError('SESSION_FULL', 409, '자동 별명을 더 만들 수 없습니다.');
}

export function defaultSettings(config) {
  return {
    mode: 'principle_match',
    durationSec: 60,
    difficulty: 'normal',
    filters: {},
    showRanking: true,
    minGroupSize: config.minGroupSize ?? 5,
  };
}

/**
 * 설정 일부(patch)를 검증해 새 설정을 돌려준다. 알 수 없는 키·범위 밖 값은 EngineError(400).
 * minGroupSize는 기관 기준(MIN_GROUP_SIZE)보다 낮출 수 없다.
 */
export function mergeSettings(current, patch, { deckApi, bundle, policyMinGroupSize }) {
  if (patch === undefined || patch === null) return { ...current, filters: { ...current.filters } };
  if (typeof patch !== 'object' || Array.isArray(patch)) throw new EngineError('BAD_SETTINGS', 400, '설정 형식이 올바르지 않습니다.');
  const allowed = ['mode', 'durationSec', 'difficulty', 'filters', 'showRanking', 'minGroupSize'];
  for (const k of Object.keys(patch)) {
    if (!allowed.includes(k)) throw new EngineError('BAD_SETTINGS', 400, `알 수 없는 설정 항목입니다: ${k}`);
  }
  const next = { ...current, filters: { ...current.filters } };
  if ('mode' in patch) {
    if (!deckApi.MODES.includes(patch.mode)) throw new EngineError('BAD_SETTINGS', 400, '알 수 없는 게임 모드입니다.');
    next.mode = patch.mode;
  }
  if ('durationSec' in patch) {
    const d = patch.durationSec;
    if (!Number.isInteger(d) || d < 15 || d > 300) throw new EngineError('BAD_SETTINGS', 400, '제한시간은 15~300초 사이의 정수여야 합니다.');
    next.durationSec = d;
  }
  if ('difficulty' in patch) {
    const diffs = deckApi.DIFFICULTIES || ['easy', 'normal'];
    if (!diffs.includes(patch.difficulty)) throw new EngineError('BAD_SETTINGS', 400, '난이도는 easy 또는 normal이어야 합니다.');
    next.difficulty = patch.difficulty;
  }
  if ('showRanking' in patch) {
    if (typeof patch.showRanking !== 'boolean') throw new EngineError('BAD_SETTINGS', 400, 'showRanking은 true/false여야 합니다.');
    next.showRanking = patch.showRanking;
  }
  if ('minGroupSize' in patch) {
    const m = patch.minGroupSize;
    if (!Number.isInteger(m) || m < policyMinGroupSize || m > 1000) {
      throw new EngineError('BAD_SETTINGS', 400, `최소 집단 크기는 기관 기준(${policyMinGroupSize}) 이상 1000 이하의 정수여야 합니다.`);
    }
    next.minGroupSize = m;
  }
  if ('filters' in patch) {
    const f = patch.filters;
    if (f === null || typeof f !== 'object' || Array.isArray(f)) throw new EngineError('BAD_SETTINGS', 400, '필터 형식이 올바르지 않습니다.');
    for (const k of Object.keys(f)) {
      if (!['principleIds', 'roles'].includes(k)) throw new EngineError('BAD_SETTINGS', 400, `알 수 없는 필터입니다: ${k}`);
      if (f[k] !== undefined && f[k] !== null && (!Array.isArray(f[k]) || f[k].length > 50 || f[k].some((x) => typeof x !== 'string'))) {
        throw new EngineError('BAD_SETTINGS', 400, `${k} 필터는 문자열 배열이어야 합니다.`);
      }
    }
    next.filters = {};
    if (Array.isArray(f.principleIds) && f.principleIds.length) next.filters.principleIds = [...f.principleIds];
    if (Array.isArray(f.roles) && f.roles.length) next.filters.roles = [...f.roles];
  }
  // 덱이 실제로 만들어지는지 확인(필터 결과 0문항 등)
  try {
    const d = deckApi.buildDeck(bundle, { mode: next.mode, difficulty: next.difficulty, filters: next.filters, seed: 'settings-check' });
    next.filters = { ...d.filters };
  } catch (err) {
    throw new EngineError(err.code === 'EMPTY_DECK' ? 'EMPTY_DECK' : 'BAD_SETTINGS', 400, err.message || '설정으로 덱을 만들 수 없습니다.');
  }
  return next;
}

/** 저장소 저널 재적용: 스냅샷 이후 수락된 답을 세션에 다시 반영. 적용했으면 true. */
export function applyAnswerRecord(session, rec) {
  if (!rec || rec.type !== 'answer') return false;
  const r = session.rounds.find((x) => x.roundId === rec.roundId);
  if (!r || !session.players[rec.playerId] || r.state === 'CANCELLED') return false;
  const q = r.deck.questions[rec.index];
  if (!q || q.questionId !== rec.questionId) return false;
  let prog = r.progress[rec.playerId];
  if (!prog) prog = r.progress[rec.playerId] = { nextIndex: 0, answers: {}, idem: {} };
  if (prog.answers[rec.questionId]) return false;
  prog.answers[rec.questionId] = { optionId: rec.optionId, correct: rec.correct === true, at: rec.at };
  prog.nextIndex = Math.max(prog.nextIndex, rec.index + 1);
  prog.idem[rec.idempotencyKey] = rec.ack;
  return true;
}

export function currentRound(session) {
  if (!session.currentRoundId) return null;
  return session.rounds.find((r) => r.roundId === session.currentRoundId) || null;
}

/**
 * 서버 시계로 지연 전환을 평가한다. 바뀌었으면 true.
 * COUNTDOWN→PLAYING(now ≥ startAt), PLAYING→LOCKED(now ≥ endAt, lockedAt=endAt), 세션 만료→ENDED.
 */
export function advance(session, now) {
  let changed = false;
  if (session.state !== 'ENDED' && session.expiresAt && now >= session.expiresAt) {
    endSessionInPlace(session, session.expiresAt);
    changed = true;
  }
  const r = currentRound(session);
  if (r) {
    if (r.state === 'COUNTDOWN' && now >= r.startAt) {
      r.state = 'PLAYING';
      changed = true;
    }
    if (r.state === 'PLAYING' && now >= r.endAt) {
      lockInPlace(session, r, r.endAt);
      changed = true;
    }
  }
  return changed;
}

function lockInPlace(session, r, at) {
  r.state = 'LOCKED';
  r.lockedAt = at;
  // 참가자 고정: 마감 시각까지 입장한 사람 + 답을 낸 사람
  const ids = new Set();
  for (const [pid, p] of Object.entries(session.players)) if (p.joinedAt <= at) ids.add(pid);
  for (const pid of Object.keys(r.progress)) ids.add(pid);
  r.participantIds = [...ids];
}

function endSessionInPlace(session, at) {
  const r = currentRound(session);
  if (r && ['COUNTDOWN', 'PLAYING'].includes(r.state)) lockInPlace(session, r, Math.min(at, r.endAt ?? at));
  session.state = 'ENDED';
  session.endedAt = at;
  session.epoch += 1;
  session.practice = { on: false, question: null };
}

// ---------------------------------------------------------------------------
// 세션 관리자: 저장소·타이머·롱폴 대기자·조회 뷰
// ---------------------------------------------------------------------------
export function createSessionManager({ store, bundle, deckApi, clock, config, tokens, logger = console }) {
  const timers = new Map(); // sessionId -> Set<timer>
  const waiters = new Map(); // sessionId -> Set<fn>
  const liveTimers = new Map(); // sessionId -> real timeout (버전 합치기)
  const practiceDecks = new Map(); // 개인 연습 덱 캐시
  const principleTitle = (id) => bundle.principleById.get(id)?.shortTitle ?? bundle.principleById.get(id)?.english ?? id;
  const policyMinGroupSize = config.minGroupSize ?? 5;
  const demoLabel = config.releaseProfile === 'production' ? null : '시연 모드 · 개발 미리보기';

  function now() {
    return clock.now();
  }

  function notify(sessionId) {
    const set = waiters.get(sessionId);
    if (!set) return;
    waiters.delete(sessionId);
    for (const fn of set) {
      try {
        fn();
      } catch {}
    }
  }

  function commit(session) {
    session.version += 1;
    const t = liveTimers.get(session.sessionId);
    if (t) {
      clearTimeout(t);
      liveTimers.delete(session.sessionId);
    }
    store.put(session, { durable: true });
    notify(session.sessionId);
  }

  /** 답변 등 잦은 변경: 즉시 저장, 버전 증가(롱폴 깨우기)는 liveCoalesceMs로 합친다. */
  function commitLive(session) {
    store.put(session);
    if (liveTimers.has(session.sessionId)) return;
    const t = setTimeout(() => {
      liveTimers.delete(session.sessionId);
      const s = store.get(session.sessionId);
      if (!s) return;
      s.version += 1;
      store.put(s);
      notify(s.sessionId);
    }, config.liveCoalesceMs ?? 500);
    if (t.unref) t.unref();
    liveTimers.set(session.sessionId, t);
  }

  function clearTimers(sessionId) {
    const set = timers.get(sessionId);
    if (set) for (const t of set) clock.clearTimeout(t);
    timers.delete(sessionId);
  }

  function scheduleAt(sessionId, at) {
    const delay = at - now();
    if (delay < 0) return;
    let set = timers.get(sessionId);
    if (!set) timers.set(sessionId, (set = new Set()));
    const t = clock.setTimeout(() => {
      set.delete(t);
      const s = store.get(sessionId);
      if (!s) return;
      if (advance(s, now())) commit(s);
      else if (now() < at) scheduleAt(sessionId, at); // 타이머가 조금 일찍 깨어난 경우
    }, delay);
    set.add(t);
  }

  function scheduleRound(session) {
    clearTimers(session.sessionId);
    const r = currentRound(session);
    if (!r) return;
    if (r.state === 'COUNTDOWN') scheduleAt(session.sessionId, r.startAt);
    if (r.state === 'COUNTDOWN' || r.state === 'PLAYING') scheduleAt(session.sessionId, r.endAt);
    if (session.expiresAt && session.state !== 'ENDED') scheduleAt(session.sessionId, Math.min(session.expiresAt, now() + 2 ** 30));
  }

  /** 세션 조회 + 지연 전환 평가. */
  function get(sessionId) {
    if (typeof sessionId !== 'string' || !ID_RE.test(sessionId)) return null;
    const s = store.get(sessionId);
    if (!s) return null;
    if (advance(s, now())) commit(s);
    return s;
  }

  function must(sessionId) {
    const s = get(sessionId);
    if (!s) throw new EngineError('SESSION_NOT_FOUND', 404, '세션을 찾을 수 없습니다.');
    return s;
  }

  function mustLive(s) {
    if (s.state === 'ENDED') throw new EngineError('SESSION_ENDED', 409, '이미 종료된 세션입니다.');
  }

  function purgeOld() {
    const cutoff = now() - 24 * 60 * 60 * 1000;
    for (const s of store.list()) {
      if (s.state === 'ENDED' && (s.endedAt ?? 0) < cutoff && typeof store.delete === 'function') store.delete(s.sessionId);
    }
  }

  function createSession(settingsPatch) {
    purgeOld();
    const settings = mergeSettings(defaultSettings(config), settingsPatch, { deckApi, bundle, policyMinGroupSize });
    let joinCode;
    for (let i = 0; ; i++) {
      joinCode = generateJoinCode();
      const other = store.findByJoinCode(joinCode);
      if (!other) break;
      if (advance(other, now())) {
        commit(other);
        if (other.state === 'ENDED') break;
      }
      if (i > 50) throw new EngineError('JOIN_CODE_EXHAUSTED', 503, '참가 코드를 만들 수 없습니다. 잠시 후 다시 시도해 주세요.');
    }
    const t = now();
    const session = {
      sessionId: rid('s_'),
      joinCode,
      createdAt: t,
      expiresAt: t + (config.sessionTtlMs ?? 12 * 3600_000),
      state: 'LOBBY',
      endedAt: null,
      epoch: 1,
      version: 1,
      contentVersion: bundle.version,
      settings,
      players: {},
      rounds: [],
      currentRoundId: null,
      practice: { on: false, question: null },
    };
    store.put(session, { durable: true });
    scheduleRound(session);
    return session;
  }

  function patchSettings(s, patch) {
    mustLive(s);
    s.settings = mergeSettings(s.settings, patch, { deckApi, bundle, policyMinGroupSize });
    commit(s);
    return s;
  }

  function createRound(s) {
    mustLive(s);
    const cur = currentRound(s);
    if (cur && ACTIVE_ROUND_STATES.includes(cur.state)) {
      throw new EngineError('ROUND_ACTIVE', 409, '진행 중인 라운드가 있습니다. 결과 공개 또는 취소 후 새 라운드를 만드세요.');
    }
    const settings = { ...s.settings, filters: { ...s.settings.filters } };
    const seed = randomBytes(12).toString('hex');
    let deck;
    try {
      deck = deckApi.buildDeck(bundle, { mode: settings.mode, difficulty: settings.difficulty, filters: settings.filters, seed });
    } catch (err) {
      throw new EngineError(err.code === 'EMPTY_DECK' ? 'EMPTY_DECK' : 'DECK_ERROR', 400, err.message || '덱을 만들 수 없습니다.');
    }
    const round = {
      roundId: rid('r_'),
      mode: settings.mode,
      settings,
      seed,
      contentVersion: deck.contentVersion ?? bundle.version,
      contentLabel: deck.contentLabel ?? bundle.label,
      state: 'LOBBY',
      createdAt: now(),
      startAt: null,
      endAt: null,
      lockedAt: null,
      revealedAt: null,
      cancelled: null,
      participantIds: null,
      deck: { deckId: deck.deckId, questions: deck.questions },
      progress: {},
    };
    s.rounds.push(round);
    s.currentRoundId = round.roundId;
    commit(s);
    return s;
  }

  function mustRound(s, roundId) {
    const r = currentRound(s);
    if (!r || r.roundId !== roundId) {
      if (s.rounds.some((x) => x.roundId === roundId)) throw new EngineError('STALE_ROUND', 409, '지난 라운드입니다.');
      throw new EngineError('ROUND_NOT_FOUND', 404, '라운드를 찾을 수 없습니다.');
    }
    return r;
  }

  function startRound(s, roundId) {
    mustLive(s);
    const r = mustRound(s, roundId);
    if (!['DRAFT', 'LOBBY'].includes(r.state)) throw new EngineError('ROUND_STATE', 409, '대기 중인 라운드만 시작할 수 있습니다.');
    const t = now();
    r.startAt = t + COUNTDOWN_MS;
    r.endAt = r.startAt + r.settings.durationSec * 1000;
    r.state = 'COUNTDOWN';
    s.practice = { on: false, question: null };
    commit(s);
    scheduleRound(s);
    return s;
  }

  function closeRound(s, roundId) {
    mustLive(s);
    const r = mustRound(s, roundId);
    if (!['COUNTDOWN', 'PLAYING'].includes(r.state)) throw new EngineError('ROUND_STATE', 409, '진행 중인 라운드만 마감할 수 있습니다.');
    const t = now();
    r.plannedEndAt = r.endAt;
    r.endAt = Math.min(r.endAt, t);
    lockInPlace(s, r, t);
    clearTimers(s.sessionId);
    commit(s);
    scheduleRound(s);
    return s;
  }

  function revealRound(s, roundId) {
    mustLive(s);
    const r = mustRound(s, roundId);
    if (r.state !== 'LOCKED') throw new EngineError('ROUND_STATE', 409, '마감된 라운드만 결과를 공개할 수 있습니다.');
    r.state = 'RESULTS';
    r.revealedAt = now();
    commit(s);
    return s;
  }

  function cancelRound(s, roundId, reason) {
    mustLive(s);
    const r = mustRound(s, roundId);
    if (['RESULTS', 'CANCELLED'].includes(r.state)) throw new EngineError('ROUND_STATE', 409, '이미 공개되었거나 취소된 라운드입니다.');
    let why = typeof reason === 'string' ? reason.normalize('NFC').trim().slice(0, 100) : '';
    if (!why) why = '강사 취소';
    r.state = 'CANCELLED';
    r.cancelled = { reason: why, at: now() };
    // 결과 폐기: 개별 응답을 지운다(집계·CSV에도 남지 않음)
    r.progress = {};
    r.participantIds = [];
    clearTimers(s.sessionId);
    commit(s);
    scheduleRound(s);
    return s;
  }

  function practiceBlocked(s) {
    const r = currentRound(s);
    return Boolean(r && ['COUNTDOWN', 'PLAYING'].includes(r.state));
  }

  function setPractice(s, on) {
    mustLive(s);
    if (typeof on !== 'boolean') throw new EngineError('BAD_REQUEST', 400, 'on은 true/false여야 합니다.');
    if (on) {
      if (practiceBlocked(s)) throw new EngineError('ROUND_STATE', 409, '라운드 진행 중에는 연습 문항을 열 수 없습니다.');
      const st = s.settings;
      const d = deckApi.buildDeck(bundle, { mode: st.mode, difficulty: st.difficulty, filters: st.filters, seed: `practice|${s.sessionId}` });
      s.practice = { on: true, question: d.questions[0] };
    } else {
      s.practice = { on: false, question: null };
    }
    commit(s);
    return s;
  }

  function endSession(s) {
    if (s.state === 'ENDED') return s;
    endSessionInPlace(s, now());
    clearTimers(s.sessionId);
    commit(s);
    return s;
  }

  // ---------- 참가자 ----------
  function findByJoinCode(code) {
    if (typeof code !== 'string') return null;
    const c = code.trim().toUpperCase();
    if (!JOIN_CODE_RE.test(c)) return null;
    const s = store.findByJoinCode(c);
    if (!s) return null;
    if (advance(s, now())) commit(s);
    return s.state === 'ENDED' ? null : s;
  }

  function join({ joinCode, alias, showAlias }) {
    const s = findByJoinCode(joinCode);
    if (!s) throw new EngineError('JOIN_CODE_INVALID', 404, '참가 코드가 올바르지 않거나 종료된 세션입니다.');
    if (Object.keys(s.players).length >= MAX_PLAYERS) throw new EngineError('SESSION_FULL', 409, '세션 정원이 찼습니다.');
    if (showAlias !== undefined && typeof showAlias !== 'boolean') throw new EngineError('BAD_REQUEST', 400, 'showAlias는 true/false여야 합니다.');
    const taken = new Set(Object.values(s.players).map((p) => p.alias.toLowerCase()));
    let finalAlias;
    let custom = false;
    const norm = alias === undefined || alias === null ? '' : normalizeAlias(alias);
    if (norm === null) throw new EngineError('BAD_ALIAS', 400, '별명 형식이 올바르지 않습니다.');
    if (norm) {
      const problem = aliasProblem(norm);
      if (problem) throw new EngineError('BAD_ALIAS', 400, problem);
      if (taken.has(norm.toLowerCase())) throw new EngineError('ALIAS_TAKEN', 409, '이미 사용 중인 별명입니다. 다른 별명을 입력해 주세요.');
      finalAlias = norm;
      custom = true;
    } else {
      finalAlias = autoAlias(taken);
    }
    const playerId = rid('p_');
    s.players[playerId] = { alias: finalAlias, showAlias: showAlias === true, joinedAt: now(), custom };
    commit(s);
    const { token } = tokens.issue({ role: 'player', sessionId: s.sessionId, subjectId: playerId, epoch: s.epoch, exp: s.expiresAt });
    return { playerToken: token, playerId, alias: finalAlias, sessionId: s.sessionId };
  }

  function mustPlayer(s, playerId) {
    const p = s.players[playerId];
    if (!p) throw new EngineError('PLAYER_NOT_FOUND', 403, '참가 정보를 찾을 수 없습니다. 다시 입장해 주세요.');
    return p;
  }

  function setConsent(s, playerId, showAlias) {
    const p = mustPlayer(s, playerId);
    if (typeof showAlias !== 'boolean') throw new EngineError('BAD_REQUEST', 400, 'showAlias는 true/false여야 합니다.');
    if (p.showAlias !== showAlias) {
      p.showAlias = showAlias;
      commit(s);
    }
    return { showAlias: p.showAlias };
  }

  function progressCounts(r, playerId) {
    const st = playerStats(r, playerId);
    return {
      nextIndex: st.nextIndex,
      answeredCount: st.answered,
      skippedCount: st.skipped,
      finished: st.nextIndex >= r.deck.questions.length,
    };
  }

  function nextQuestionOf(r, nextIndex) {
    if (r.state !== 'PLAYING') return null;
    const q = r.deck.questions[nextIndex];
    return q ? deckApi.publicQuestion(q) : null;
  }

  function ack(r, playerId, accepted, reason, extra = {}) {
    const c = r ? progressCounts(r, playerId) : { nextIndex: 0, answeredCount: 0, skippedCount: 0, finished: false };
    const out = { accepted, duplicate: false };
    if (reason) out.reason = reason;
    Object.assign(out, c, { nextQuestion: r ? nextQuestionOf(r, c.nextIndex) : null, serverNow: now() }, extra);
    return out;
  }

  /** 답변 처리 (§6.2 순서). 반환: AnswerAck (정오 정보 없음). */
  function answer(s, playerId, body) {
    if (!body || typeof body !== 'object') throw new EngineError('BAD_REQUEST', 400, '요청 형식이 올바르지 않습니다.');
    const { roundId, questionId, idempotencyKey } = body;
    const optionId = body.optionId === undefined ? undefined : body.optionId;
    if (typeof roundId !== 'string' || !ID_RE.test(roundId)) throw new EngineError('BAD_REQUEST', 400, 'roundId가 올바르지 않습니다.');
    if (typeof questionId !== 'string' || questionId.length > 64) throw new EngineError('BAD_REQUEST', 400, 'questionId가 올바르지 않습니다.');
    if (typeof idempotencyKey !== 'string' || !IDEM_RE.test(idempotencyKey)) throw new EngineError('BAD_REQUEST', 400, 'idempotencyKey가 올바르지 않습니다(1~64자 영문·숫자·-_:.).');
    if (!(optionId === null || (typeof optionId === 'string' && optionId.length <= 64))) {
      throw new EngineError('BAD_REQUEST', 400, 'optionId는 문자열 또는 null(건너뛰기)이어야 합니다.');
    }
    mustPlayer(s, playerId);
    if (s.state === 'ENDED') throw new EngineError('SESSION_ENDED', 409, '이미 종료된 세션입니다.');

    const target = s.rounds.find((x) => x.roundId === roundId);
    if (!target) return ack(null, playerId, false, 'STALE_ROUND');
    // 멱등성: 같은 키 재요청은 최초 수락 결과를 그대로 (마감 후 재전송이라도)
    const prevAck = target.progress[playerId]?.idem?.[idempotencyKey];
    if (prevAck) {
      return {
        ...prevAck,
        duplicate: true,
        nextQuestion: nextQuestionOf(target, prevAck.nextIndex),
        serverNow: now(),
      };
    }
    const r = currentRound(s);
    if (!r || r.roundId !== roundId) return ack(r, playerId, false, 'STALE_ROUND');
    if (r.state === 'CANCELLED') return ack(null, playerId, false, 'STALE_ROUND');
    const t = now();
    if (r.state === 'LOCKED' || r.state === 'RESULTS' || (r.state === 'PLAYING' && t >= r.endAt)) return ack(r, playerId, false, 'LOCKED');
    if (r.state !== 'PLAYING') return ack(r, playerId, false, 'NOT_PLAYING');

    let prog = r.progress[playerId];
    const nextIndex = prog ? prog.nextIndex : 0;
    const q = r.deck.questions[nextIndex];
    if (!q || q.questionId !== questionId) return ack(r, playerId, false, 'OUT_OF_ORDER');
    if (optionId !== null && !q.options.some((o) => o.optionId === optionId)) return ack(r, playerId, false, 'BAD_OPTION');

    if (!prog) prog = r.progress[playerId] = { nextIndex: 0, answers: {}, idem: {} };
    prog.answers[q.questionId] = { optionId, correct: optionId !== null && optionId === q.answerOptionId, at: t };
    prog.nextIndex = nextIndex + 1;
    const c = progressCounts(r, playerId);
    const core = { accepted: true, duplicate: false, ...c };
    prog.idem[idempotencyKey] = core;
    // 파일 저장소: 수락 응답 전에 저널에 동기 기록(강제 종료에도 수락된 답 보존)
    if (typeof store.append === 'function') {
      store.append({ type: 'answer', sessionId: s.sessionId, roundId: r.roundId, playerId, questionId: q.questionId, index: nextIndex, optionId, correct: prog.answers[q.questionId].correct, at: t, idempotencyKey, ack: core });
    }
    commitLive(s);
    return { accepted: true, duplicate: false, ...c, nextQuestion: nextQuestionOf(r, c.nextIndex), serverNow: t };
  }

  function practiceAnswer(s, playerId, optionId) {
    mustPlayer(s, playerId);
    if (!s.practice?.on || !s.practice.question) throw new EngineError('PRACTICE_OFF', 409, '지금은 연습 문항이 열려 있지 않습니다.');
    if (practiceBlocked(s)) throw new EngineError('PRACTICE_BLOCKED', 403, '라운드 진행 중에는 연습할 수 없습니다.');
    const q = s.practice.question;
    if (typeof optionId !== 'string' || !q.options.some((o) => o.optionId === optionId)) throw new EngineError('BAD_OPTION', 400, '보기가 올바르지 않습니다.');
    return { questionId: q.questionId, correct: optionId === q.answerOptionId, answerOptionId: q.answerOptionId, correctLabel: correctLabelOf(q), explanation: q.explanation ?? '', scored: false };
  }

  // ---------- 개인 연습 덱 ----------
  function encodePracticeId(params) {
    return 'pd.' + Buffer.from(JSON.stringify(params)).toString('base64url');
  }
  function practiceDeckFor(params) {
    const id = encodePracticeId(params);
    let d = practiceDecks.get(id);
    if (!d) {
      try {
        d = deckApi.buildDeck(bundle, params);
      } catch (err) {
        throw new EngineError(err.code === 'EMPTY_DECK' ? 'EMPTY_DECK' : 'BAD_REQUEST', 400, err.message || '연습 덱을 만들 수 없습니다.');
      }
      if (practiceDecks.size > 200) practiceDecks.delete(practiceDecks.keys().next().value);
      practiceDecks.set(id, d);
    }
    return { id, deck: d };
  }

  function personalPracticeDeck(s, playerId, query) {
    mustPlayer(s, playerId);
    if (practiceBlocked(s)) throw new EngineError('PRACTICE_BLOCKED', 403, '라운드 진행 중에는 개인 연습을 할 수 없습니다.');
    const mode = query.mode || s.settings.mode;
    if (!deckApi.MODES.includes(mode)) throw new EngineError('BAD_REQUEST', 400, '알 수 없는 게임 모드입니다.');
    const difficulty = query.difficulty || 'normal';
    const list = (v) => (v ? String(v).split(',').map((x) => x.trim()).filter(Boolean).slice(0, 50) : undefined);
    const filters = {};
    if (list(query.principleIds)) filters.principleIds = list(query.principleIds);
    if (list(query.roles)) filters.roles = list(query.roles);
    const seed = randomBytes(6).toString('hex');
    const { id, deck } = practiceDeckFor({ mode, difficulty, filters, seed });
    return {
      deckId: id,
      mode,
      difficulty,
      filters: deck.filters,
      total: deck.questions.length,
      contentLabel: bundle.label,
      questions: deck.questions.map((q) => deckApi.publicQuestion(q)),
    };
  }

  function personalPracticeCheck(s, playerId, body) {
    mustPlayer(s, playerId);
    if (practiceBlocked(s)) throw new EngineError('PRACTICE_BLOCKED', 403, '라운드 진행 중에는 개인 연습을 할 수 없습니다.');
    const { deckId, questionId, optionId } = body || {};
    if (typeof deckId !== 'string' || !deckId.startsWith('pd.') || deckId.length > 600) throw new EngineError('BAD_REQUEST', 400, 'deckId가 올바르지 않습니다.');
    let params;
    try {
      params = JSON.parse(Buffer.from(deckId.slice(3), 'base64url').toString('utf8'));
    } catch {
      throw new EngineError('BAD_REQUEST', 400, 'deckId가 올바르지 않습니다.');
    }
    if (!params || typeof params !== 'object' || typeof params.seed !== 'string') throw new EngineError('BAD_REQUEST', 400, 'deckId가 올바르지 않습니다.');
    const { deck } = practiceDeckFor({ mode: params.mode, difficulty: params.difficulty, filters: params.filters || {}, seed: params.seed });
    const q = deck.questions.find((x) => x.questionId === questionId);
    if (!q) throw new EngineError('QUESTION_NOT_FOUND', 404, '문항을 찾을 수 없습니다.');
    if (typeof optionId !== 'string' || !q.options.some((o) => o.optionId === optionId)) throw new EngineError('BAD_OPTION', 400, '보기가 올바르지 않습니다.');
    return { correct: optionId === q.answerOptionId, answerOptionId: q.answerOptionId, correctLabel: correctLabelOf(q), explanation: q.explanation ?? '' };
  }

  // ---------- 뷰 ----------
  function roundPublic(r) {
    if (!r) return null;
    const out = {
      roundId: r.roundId,
      mode: r.mode,
      state: r.state,
      durationSec: r.settings.durationSec,
      startAt: r.startAt,
      endAt: r.endAt,
      total: r.deck.questions.length,
      contentLabel: r.contentLabel ?? bundle.label,
    };
    if (r.cancelled) out.cancelled = { reason: r.cancelled.reason };
    return out;
  }

  function practiceView(s) {
    return { on: Boolean(s.practice?.on), question: s.practice?.on && s.practice.question ? deckApi.publicQuestion(s.practice.question) : null };
  }

  function joinUrlOf(s, origin) {
    return `${config.publicOrigin || origin}/j/${s.joinCode}`;
  }

  function projectorTokenOf(s) {
    return tokens.issue({ role: 'projector', sessionId: s.sessionId, subjectId: 'projector', epoch: s.epoch, exp: s.expiresAt }).token;
  }

  function resultsOf(r, s) {
    return computeResults(r, s.players, { principleTitle, minGroupSize: policyMinGroupSize });
  }

  function teacherView(s, origin) {
    const r = currentRound(s);
    const base = config.publicOrigin || origin;
    const projectorToken = s.state === 'ENDED' ? null : projectorTokenOf(s);
    return {
      sessionId: s.sessionId,
      joinCode: s.joinCode,
      joinUrl: joinUrlOf(s, origin),
      projectorToken,
      projectorUrl: projectorToken ? `${base}/projector.html#t=${projectorToken}` : null,
      state: s.state,
      version: s.version,
      serverNow: now(),
      settings: r ? r.settings : s.settings,
      nextRoundSettings: s.settings,
      playerCount: Object.keys(s.players).length,
      round: roundPublic(r),
      live: r ? liveCounts(r, s.players) : { answeredPlayers: 0, finishedPlayers: 0, totalAnswers: 0 },
      results: r && ['LOCKED', 'RESULTS'].includes(r.state) ? resultsOf(r, s) : null,
      practice: practiceView(s),
      history: s.rounds.map((x) => ({ roundId: x.roundId, mode: x.mode, state: x.state })),
      demoLabel,
    };
  }

  function playerView(s, playerId) {
    const p = mustPlayer(s, playerId);
    const r = currentRound(s);
    let play = null;
    if (r && r.state === 'PLAYING') {
      const c = progressCounts(r, playerId);
      play = { ...c, question: nextQuestionOf(r, c.nextIndex) };
    }
    return {
      sessionId: s.sessionId,
      state: s.state,
      version: s.version,
      serverNow: now(),
      me: { playerId, alias: p.alias, showAlias: p.showAlias },
      round: roundPublic(r),
      practice: practiceView(s),
      play,
    };
  }

  function projectorView(s, origin) {
    const r = currentRound(s);
    const live = r ? liveCounts(r, s.players) : { answeredPlayers: 0, finishedPlayers: 0 };
    return {
      sessionId: s.sessionId,
      state: s.state,
      version: s.version,
      serverNow: now(),
      joinCode: s.joinCode,
      joinUrl: joinUrlOf(s, origin),
      playerCount: Object.keys(s.players).length,
      round: roundPublic(r),
      live: { finishedPlayers: live.finishedPlayers, answeredPlayers: live.answeredPlayers },
      results: r && r.state === 'RESULTS' ? resultsOf(r, s) : null,
      practice: practiceView(s),
      demoLabel,
    };
  }

  function playerResult(s, playerId, roundId) {
    mustPlayer(s, playerId);
    const r = roundId ? s.rounds.find((x) => x.roundId === roundId) : currentRound(s);
    if (!r) throw new EngineError('ROUND_NOT_FOUND', 404, '라운드를 찾을 수 없습니다.');
    if (r.state !== 'RESULTS') throw new EngineError('NOT_REVEALED', 409, '아직 결과가 공개되지 않았습니다.');
    return computePlayerResult(r, s.players, playerId, { principleTitle });
  }

  function csv(s) {
    return exportCsv(s, { principleTitle });
  }

  /** 롱폴: 버전이 since와 다르면 즉시, 아니면 변경 또는 timeoutMs까지 대기. */
  function waitForChange(sessionId, since, timeoutMs, onAbort) {
    return new Promise((resolve) => {
      const s = get(sessionId);
      if (!s || s.version !== since) return resolve();
      let set = waiters.get(sessionId);
      if (!set) waiters.set(sessionId, (set = new Set()));
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        waiters.get(sessionId)?.delete(finish);
        resolve();
      };
      const t = setTimeout(finish, timeoutMs);
      if (t.unref) t.unref();
      set.add(finish);
      if (onAbort) onAbort(finish);
    });
  }

  function epochOf(sessionId) {
    const s = get(sessionId);
    if (!s || s.state === 'ENDED') return null;
    return s.epoch;
  }

  /** 시작 시: 저장소에서 읽은 세션들의 지연 전환 평가 + 타이머 재설정. */
  function restore() {
    for (const s of store.list()) {
      if (advance(s, now())) commit(s);
      if (s.state !== 'ENDED') scheduleRound(s);
    }
  }

  function close() {
    for (const id of [...timers.keys()]) clearTimers(id);
    for (const t of liveTimers.values()) clearTimeout(t);
    liveTimers.clear();
    for (const id of [...waiters.keys()]) notify(id);
  }

  function waiterCount() {
    let n = 0;
    for (const set of waiters.values()) n += set.size;
    return n;
  }

  return {
    get,
    must,
    createSession,
    patchSettings,
    createRound,
    startRound,
    closeRound,
    revealRound,
    cancelRound,
    setPractice,
    endSession,
    findByJoinCode,
    join,
    setConsent,
    answer,
    practiceAnswer,
    personalPracticeDeck,
    personalPracticeCheck,
    teacherView,
    playerView,
    projectorView,
    playerResult,
    csv,
    waitForChange,
    epochOf,
    restore,
    close,
    waiterCount,
    joinUrlOf,
  };
}
