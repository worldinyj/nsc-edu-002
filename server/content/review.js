// 콘텐츠 관리자 검토 보조(SB-05). 자동 점검 힌트만 만든다. 승인 여부를 바꾸지 않는다.
// 힌트 종류
//  - title_in_definition: 정의 문장에 그 속성의 이름이 그대로 들어 있어 키워드 러시에서 가려짐(○○)
//  - similar_sibling: 같은 원칙 안의 다른 속성 정의와 글자 겹침이 커서 헷갈릴 수 있음
//  - distractor_overlap: 직급 문항의 오답 원칙 이름 일부가 문장에 나타남(오답도 맞아 보일 수 있음)
//  - near_duplicate: 다른 직급 문항과 문장이 거의 같음
import { validateFramework, validateRoleQuestions } from './loader.js';
import { buildDeck, MODES } from '../engine/deck.js';

const norm = (s) => String(s || '').replace(/\s+/g, '');
const stripTags = (s) => String(s || '').replace(/\[[^\]]*\]/g, '');

function bigrams(s) {
  const t = norm(stripTags(s));
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

export function similarity(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

const COMMON = /^(모든|종사자는|리더는|원자력안전|원자력안전을|원자력안전이|원자력안전에|한다\.?)$/;

export function buildReviewReport(bundle, { siblingThreshold = 0.34, duplicateThreshold = 0.5 } = {}) {
  const fw = bundle.framework;
  const rq = bundle.roleQuestions;
  const hints = [];
  const principleById = new Map(fw.principles.map((p) => [p.id, p]));

  for (const p of fw.principles) {
    for (const a of p.attributes) {
      if (norm(a.definition).includes(norm(a.title))) {
        hints.push({ itemId: a.id, kind: 'title_in_definition', detail: '정의에 속성 이름이 그대로 있어 키워드 러시에서 ○○로 가려져요.' });
      }
      for (const b of p.attributes) {
        if (b.id <= a.id) continue;
        const sim = similarity(a.definition, b.definition);
        if (sim >= siblingThreshold) {
          hints.push({ itemId: a.id, kind: 'similar_sibling', related: b.id, score: Math.round(sim * 100) / 100, detail: `${b.id} 정의와 표현이 많이 겹쳐요. 보기로 함께 나오면 헷갈릴 수 있어요.` });
        }
      }
    }
  }

  const qs = rq.questions;
  for (const q of qs) {
    const words = norm(q.prompt);
    for (const pid of q.optionPrincipleIds) {
      if (pid === q.answerPrincipleId) continue;
      const p = principleById.get(pid);
      if (!p) continue;
      const label = p.shortTitle || '';
      const tokens = String(label).split(/\s+/).filter((w) => w.length >= 2 && !COMMON.test(w));
      const hit = tokens.find((w) => words.includes(norm(w)));
      if (hit) hints.push({ itemId: q.id, kind: 'distractor_overlap', related: pid, detail: `오답 보기 ${pid}의 이름에 있는 "${hit}"이(가) 문장에 나와요. 오답도 맞아 보일 수 있어요.` });
    }
    for (const r of qs) {
      if (r.id <= q.id) continue;
      const sim = similarity(q.prompt, r.prompt);
      if (sim >= duplicateThreshold) hints.push({ itemId: q.id, kind: 'near_duplicate', related: r.id, score: Math.round(sim * 100) / 100, detail: `${r.id} 문항과 문장이 거의 같아요.` });
    }
  }

  const deckStats = [];
  for (const mode of MODES) {
    for (const difficulty of mode === 'attribute_rush' ? ['normal', 'easy'] : ['normal']) {
      try {
        const d = buildDeck(bundle, { mode, difficulty, filters: {}, seed: 'review' });
        deckStats.push({ mode, difficulty, total: d.questions.length, ok: true });
      } catch (e) {
        deckStats.push({ mode, difficulty, total: 0, ok: false, error: e.code || String(e.message || e) });
      }
    }
  }

  const fv = validateFramework(fw);
  const rv = validateRoleQuestions(rq, fw);
  return {
    version: bundle.version,
    status: bundle.status,
    synthetic: bundle.synthetic,
    label: bundle.label,
    frameworkVersion: fw.contentVersion || null,
    roleVersion: rq.contentVersion || null,
    validation: { framework: fv, roleQuestions: rv },
    principles: fw.principles.map((p) => ({
      id: p.id, number: p.number, shortTitle: p.shortTitle || null, title: p.title, english: p.english,
      attributes: p.attributes.map((a) => ({ id: a.id, title: a.title, definition: a.definition, summary: a.summary ?? null })),
    })),
    roleQuestions: qs.map((q) => ({
      id: q.id, role: q.role, prompt: q.prompt, answerPrincipleId: q.answerPrincipleId, optionPrincipleIds: q.optionPrincipleIds,
      explanation: q.explanation, sourceRef: q.sourceRef, reviewStatus: q.reviewStatus || 'review',
    })),
    hints,
    deckStats,
  };
}
