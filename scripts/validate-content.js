#!/usr/bin/env node
// 사용법: node scripts/validate-content.js [콘텐츠 폴더]
// 폴더 생략 시 서버와 같은 규칙(CONTENT_DIR → content/private → content/synthetic)으로 선택한다.
// 실제 콘텐츠 문구는 출력하지 않는다(ID·개수만). 문제가 하나라도 있으면 종료 코드 1.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  resolveContentDir,
  validateFramework,
  validateRoleQuestions,
  buildBundle,
  ROLES,
  ROLE_LABELS,
  PRINCIPLE_ORDER,
  REPO_ROOT,
} from '../server/content/loader.js';
import { MODES, DIFFICULTIES, buildDeck, publicQuestion, MASK } from '../server/engine/deck.js';

const arg = process.argv[2];
const dir = arg ? path.resolve(process.cwd(), arg) : resolveContentDir();
const issues = [];
const out = [];
const log = (s = '') => out.push(s);

function readJson(name) {
  try {
    return JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
  } catch (e) {
    issues.push({ path: name, message: `읽기/파싱 실패: ${e.code ?? e.message}` });
    return null;
  }
}

log(`콘텐츠 검증: ${path.relative(REPO_ROOT, dir) || dir}`);
const fw = readJson('framework.json');
const rq = readJson('role_questions.json');

if (fw) for (const x of validateFramework(fw).issues) issues.push({ path: `framework:${x.path}`, message: x.message });
if (rq) for (const x of validateRoleQuestions(rq, fw).issues) issues.push({ path: `role_questions:${x.path}`, message: x.message });

if (fw && Array.isArray(fw.principles)) {
  log('');
  log('원칙별 속성 수');
  const counts = fw.principles.map((p) => `${p?.id}${Array.isArray(p?.attributes) ? p.attributes.length : '?'}`);
  const total = fw.principles.reduce((s, p) => s + (Array.isArray(p?.attributes) ? p.attributes.length : 0), 0);
  log(`  ${counts.join(' ')} = ${total}`);
  const missingShort = fw.principles.filter((p) => !p?.shortTitle).map((p) => p?.id);
  if (missingShort.length) log(`  참고: shortTitle 없음(영문명으로 표시) → ${missingShort.join(', ')}`);
}
if (rq && Array.isArray(rq.questions)) {
  log('');
  log(`직급별 문항 수 (총 ${rq.questions.length}개)`);
  for (const r of ROLES) log(`  ${ROLE_LABELS[r]}(${r}): ${rq.questions.filter((q) => q?.role === r).length}`);
  const byP = PRINCIPLE_ORDER.map((p) => `${p}${rq.questions.filter((q) => q?.answerPrincipleId === p).length}`);
  log(`  정답 원칙 분포: ${byP.join(' ')}`);
  const st = {};
  for (const q of rq.questions) st[q?.reviewStatus ?? '(없음→review)'] = (st[q?.reviewStatus ?? '(없음→review)'] ?? 0) + 1;
  log(`  reviewStatus: ${Object.entries(st).map(([k, v]) => `${k} ${v}`).join(', ')}`);
}

// 덱 생성 검사(구조가 유효할 때만)
if (fw && rq && issues.length === 0) {
  let bundle;
  try {
    bundle = buildBundle(fw, rq, { dir });
  } catch (e) {
    for (const x of e.issues ?? [{ path: '$', message: e.message }]) issues.push(x);
  }
  if (bundle) {
    log('');
    log(`버전 ${bundle.version} · 상태 ${bundle.status} · 합성 ${bundle.synthetic ? '예' : '아니오'} · 표시 라벨 "${bundle.label || '(없음)'}"`);
    log('');
    log('덱 생성 검사 (3모드 × 난이도)');
    const masked = new Set();
    for (const mode of MODES) {
      for (const difficulty of DIFFICULTIES) {
        const tag = `${mode}/${difficulty}`;
        let deck;
        try {
          deck = buildDeck(bundle, { mode, difficulty, seed: 'validate-content' });
        } catch (e) {
          issues.push({ path: tag, message: `덱 생성 실패: ${e.message}` });
          continue;
        }
        const seenKey = new Set();
        for (const q of deck.questions) {
          const p = `${tag}:${q.attributeId ?? q.sourceRef?.roleQuestionId}`;
          const ids = new Set(q.options.map((o) => o.optionId));
          const codes = new Set(q.options.map((o) => o.code));
          if (q.options.length !== 3 || ids.size !== 3 || codes.size !== 3) issues.push({ path: p, message: '보기가 서로 다른 3개가 아닙니다.' });
          if (q.options.filter((o) => o.optionId === q.answerOptionId).length !== 1) issues.push({ path: p, message: '정답 보기가 정확히 1개가 아닙니다.' });
          const key = q.attributeId ?? q.sourceRef?.roleQuestionId;
          if (seenKey.has(key)) issues.push({ path: p, message: '덱에 중복 문항이 있습니다.' });
          seenKey.add(key);
          const pub = JSON.stringify(publicQuestion(q));
          for (const k of ['answerOptionId', 'explanation', 'reviewText', 'principleId', 'attributeId', 'sourceRef']) {
            if (pub.includes(`"${k}"`)) issues.push({ path: p, message: `공개 문항에 ${k}가 포함되었습니다.` });
          }
          if (mode === 'attribute_rush') {
            const a = bundle.attributeById.get(q.attributeId);
            if (q.prompt.replace(/\s+/g, '').includes(a.title.replace(/\s+/g, '')) || q.prompt.includes(a.id)) {
              issues.push({ path: p, message: '문제 문장에 정답 속성명/코드가 남아 있습니다.' });
            }
            if (q.prompt.includes(MASK)) masked.add(a.id);
            if (q.prompt.replace(new RegExp(MASK, 'g'), '').trim().length < 5) issues.push({ path: p, message: '가린 뒤 문제 문장이 너무 짧습니다.' });
          }
        }
        log(`  ${tag}: ${deck.questions.length}문항 OK`);
      }
    }
    if (masked.size) log(`  참고: 정의에 속성명이 들어 있어 ${MASK} 처리한 속성 ${masked.size}개 → ${[...masked].sort().join(', ')}`);
  }
}

log('');
if (issues.length) {
  log(`문제 ${issues.length}건`);
  for (const x of issues) log(`  ✗ ${x.path} — ${x.message}`);
} else {
  log('문제 없음 ✓');
}
console.log(out.join('\n'));
process.exit(issues.length ? 1 : 0);
