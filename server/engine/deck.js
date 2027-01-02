// SAFETY BLITZ 60 — 세 게임 모드 덱 생성기 (TRD §3.4, 트랙 A)
// 결정적: 같은 bundle + 같은 옵션(seed 포함) → 같은 출력. 외부 의존성 없음.
import { createHash } from 'node:crypto';
import { ROLES, ROLE_LABELS } from '../content/loader.js';

export const MODES = Object.freeze(['principle_match', 'attribute_rush', 'role_decoder']);
export const DIFFICULTIES = Object.freeze(['easy', 'normal']);
export const MASK = '○○';

export class DeckError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DeckError';
    this.code = code;
  }
}

// ---------- 시드 PRNG (xmur3 → mulberry32) ----------
function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seedString) {
  return mulberry32(xmur3(String(seedString))());
}

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const B36 = '0123456789abcdefghijklmnopqrstuvwxyz';
function randToken(rng, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += B36[Math.floor(rng() * 36)];
  return s;
}

// ---------- 정답 단서 제거 ----------
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 문장에서 속성명(띄어쓰기 차이 무시)과 속성 코드를 ○○로 가린다.
 * 예: 제목 "운전 경험" → "운전경험"도 가림. 코드 "PI4"는 "PI40" 같은 더 긴 코드와 구분.
 */
export function maskAnswer(text, title, code) {
  let out = String(text);
  const compact = String(title ?? '').replace(/\s+/g, '');
  if (compact.length >= 2) {
    const pattern = Array.from(compact).map(escapeRe).join('\\s*');
    out = out.replace(new RegExp(pattern, 'g'), MASK);
  }
  if (code) out = out.replace(new RegExp(`(?<![A-Za-z])${escapeRe(code)}(?![0-9])`, 'g'), MASK);
  return out;
}

// ---------- 필터·옵션 정규화 ----------
function normList(v, allowed, name) {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new DeckError('BAD_FILTER', `${name} 필터는 배열이어야 합니다.`);
  if (v.length === 0) return undefined;
  const bad = v.filter((x) => !allowed.includes(x));
  if (bad.length) throw new DeckError('BAD_FILTER', `${name} 필터에 알 수 없는 값이 있습니다: ${bad.join(', ')}`);
  return allowed.filter((x) => v.includes(x)); // 정해진 순서로 정렬·중복 제거
}

function principleLabel(p) {
  return `${p.shortTitle ?? p.english} (${p.id})`;
}

function attributeLabel(a) {
  return `${a.title} (${a.id})`;
}

// options: [{code,label}] → 시드로 섞고 불투명 optionId 부여
function finalizeOptions(raw, answerCode, rng) {
  const shuffled = shuffle(raw, rng);
  const used = new Set();
  const options = shuffled.map((o) => {
    let id;
    do id = `o${randToken(rng, 3)}`;
    while (used.has(id));
    used.add(id);
    return { optionId: id, label: o.label, code: o.code };
  });
  const answer = options.find((o) => o.code === answerCode);
  return { options, answerOptionId: answer.optionId };
}

function pickDistinctPrinciples(candidates, count, rng) {
  // candidates: 속성 배열. 서로 다른 원칙에서 count개 선택(가능한 한).
  const out = [];
  const usedP = new Set();
  for (const a of shuffle(candidates, rng)) {
    if (out.length >= count) break;
    if (usedP.has(a.principleId)) continue;
    usedP.add(a.principleId);
    out.push(a);
  }
  for (const a of shuffle(candidates, rng)) {
    if (out.length >= count) break;
    if (!out.includes(a)) out.push(a);
  }
  return out;
}

// ---------- 모드별 문항 생성 ----------
function buildPrincipleMatch(bundle, attr, rng) {
  const principles = bundle.framework.principles;
  const p = bundle.principleById.get(attr.principleId);
  const others = shuffle(principles.filter((x) => x.id !== p.id), rng).slice(0, 2);
  const raw = [p, ...others].map((x) => ({ code: x.id, label: principleLabel(x) }));
  const { options, answerOptionId } = finalizeOptions(raw, p.id, rng);
  const explanation = `「${attr.title}」(${attr.id})은 ${p.number}. ${p.shortTitle ?? p.english}(${p.id}) 원칙의 속성입니다. ${attr.definition}`;
  return {
    prompt: attr.title,
    promptMeta: {},
    options,
    answerOptionId,
    principleId: p.id,
    attributeId: attr.id,
    sourceRef: { kind: 'framework', principleId: p.id, attributeId: attr.id },
    explanation,
    reviewText: explanation,
  };
}

function buildAttributeRush(bundle, attr, difficulty, rng) {
  const all = [...bundle.attributeById.values()];
  const siblings = all.filter((a) => a.principleId === attr.principleId && a.id !== attr.id);
  const outsiders = all.filter((a) => a.principleId !== attr.principleId);
  let distractors;
  if (difficulty === 'normal') {
    distractors = shuffle(siblings, rng).slice(0, 2);
    if (distractors.length < 2) distractors.push(...pickDistinctPrinciples(outsiders, 2 - distractors.length, rng));
  } else {
    distractors = pickDistinctPrinciples(outsiders, 2, rng);
  }
  const raw = [attr, ...distractors].map((a) => ({ code: a.id, label: attributeLabel(a) }));
  const { options, answerOptionId } = finalizeOptions(raw, attr.id, rng);
  const base = attr.summary ?? attr.definition;
  const explanation = `${attr.id} ${attr.title}: ${attr.definition}`;
  return {
    prompt: maskAnswer(base, attr.title, attr.id),
    promptMeta: {},
    options,
    answerOptionId,
    principleId: attr.principleId,
    attributeId: attr.id,
    sourceRef: { kind: 'framework', principleId: attr.principleId, attributeId: attr.id },
    explanation,
    reviewText: explanation,
  };
}

function buildRoleDecoder(bundle, q, rng) {
  const raw = q.optionPrincipleIds.map((id) => ({ code: id, label: principleLabel(bundle.principleById.get(id)) }));
  const { options, answerOptionId } = finalizeOptions(raw, q.answerPrincipleId, rng);
  return {
    prompt: q.prompt,
    promptMeta: { role: q.role, roleLabel: ROLE_LABELS[q.role] },
    options,
    answerOptionId,
    principleId: q.answerPrincipleId,
    attributeId: null,
    sourceRef: { kind: 'role', roleQuestionId: q.id, ...q.sourceRef },
    explanation: q.explanation,
    reviewText: q.explanation,
  };
}

/**
 * buildDeck(bundle, { mode, difficulty, filters:{principleIds?, roles?}, seed })
 * -> { deckId, mode, difficulty, filters, contentVersion, contentLabel, total, questions: ServerQuestion[] }
 */
export function buildDeck(bundle, { mode, difficulty = 'normal', filters = {}, seed } = {}) {
  if (!MODES.includes(mode)) throw new DeckError('UNKNOWN_MODE', `알 수 없는 게임 모드입니다: ${String(mode)}`);
  if (!DIFFICULTIES.includes(difficulty)) throw new DeckError('UNKNOWN_DIFFICULTY', `알 수 없는 난이도입니다: ${String(difficulty)}`);
  if (seed === undefined || seed === null || String(seed).length === 0) throw new DeckError('NO_SEED', 'seed가 필요합니다.');
  seed = String(seed);
  const principleIds = normList(filters?.principleIds, bundle.framework.principles.map((p) => p.id), 'principleIds');
  const roles = normList(filters?.roles, ROLES, 'roles');
  const normFilters = {};
  if (principleIds) normFilters.principleIds = principleIds;
  if (roles) normFilters.roles = roles;

  const salt = `${seed}|${mode}|${difficulty}`;
  let items; // [{ key, build(rng) }]
  if (mode === 'role_decoder') {
    items = bundle.roleQuestions.questions
      .filter((q) => (!roles || roles.includes(q.role)) && (!principleIds || principleIds.includes(q.answerPrincipleId)))
      .map((q) => ({ key: q.id, build: (rng) => buildRoleDecoder(bundle, q, rng) }));
  } else {
    items = [...bundle.attributeById.values()]
      .filter((a) => !principleIds || principleIds.includes(a.principleId))
      .map((a) => ({
        key: a.id,
        build: (rng) => (mode === 'principle_match' ? buildPrincipleMatch(bundle, a, rng) : buildAttributeRush(bundle, a, difficulty, rng)),
      }));
  }
  if (items.length === 0) throw new DeckError('EMPTY_DECK', '선택한 필터에 해당하는 문항이 없습니다.');

  const ordered = shuffle(items, createRng(`${salt}|order`));
  const idRng = createRng(`${salt}|qid`);
  const usedQ = new Set();
  const questions = ordered.map((item, index) => {
    const body = item.build(createRng(`${salt}|item|${item.key}`));
    let questionId;
    do questionId = `q${String(index + 1).padStart(2, '0')}${randToken(idRng, 4)}`;
    while (usedQ.has(questionId));
    usedQ.add(questionId);
    return { questionId, index, mode, ...body };
  });

  const deckId =
    'd' +
    createHash('sha256')
      .update(JSON.stringify([bundle.version, mode, difficulty, normFilters, seed]))
      .digest('hex')
      .slice(0, 12);
  return {
    deckId,
    mode,
    difficulty,
    filters: normFilters,
    contentVersion: bundle.version,
    contentLabel: bundle.label,
    total: questions.length,
    questions,
  };
}

/** 참가자·프로젝터용: 정답·해설·원칙·속성·출처 제거 */
export function publicQuestion(q) {
  return {
    questionId: q.questionId,
    index: q.index,
    mode: q.mode,
    prompt: q.prompt,
    promptMeta: { ...(q.promptMeta ?? {}) },
    options: q.options.map((o) => ({ optionId: o.optionId, label: o.label, code: o.code })),
  };
}
