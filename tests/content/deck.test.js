import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBundle, loadContent, ROLE_LABELS } from '../../server/content/loader.js';
import { MODES, DIFFICULTIES, buildDeck, publicQuestion, maskAnswer, DeckError, MASK } from '../../server/engine/deck.js';
import { synFramework, synRoles } from './_helpers.js';

const bundle = loadContent({ dir: 'content/synthetic' });
const ALL = MODES.flatMap((mode) => DIFFICULTIES.map((difficulty) => ({ mode, difficulty })));
const itemKey = (q) => q.attributeId ?? q.sourceRef.roleQuestionId;

test('MODES 계약', () => {
  assert.deepEqual(MODES, ['principle_match', 'attribute_rush', 'role_decoder']);
});

test('결정성: 같은 입력은 완전히 같은 덱', () => {
  for (const o of ALL) {
    const a = buildDeck(bundle, { ...o, seed: 'round-abc' });
    const b = buildDeck(bundle, { ...o, seed: 'round-abc' });
    assert.deepEqual(a, b, `${o.mode}/${o.difficulty}`);
  }
});

test('다른 시드는 순서가 다르다', () => {
  for (const mode of MODES) {
    const a = buildDeck(bundle, { mode, seed: 'seed-1' }).questions.map(itemKey);
    const b = buildDeck(bundle, { mode, seed: 'seed-2' }).questions.map(itemKey);
    assert.notDeepEqual(a, b, mode);
    assert.deepEqual([...a].sort(), [...b].sort(), `${mode}: 같은 문항 집합`);
  }
});

test('모든 문항: 서로 다른 보기 3개, 정답 정확히 1개, 덱 안 중복 없음', () => {
  for (const o of ALL) {
    for (const seed of ['a', 'b', 'c', 'd']) {
      const deck = buildDeck(bundle, { ...o, seed });
      const keys = deck.questions.map(itemKey);
      assert.equal(new Set(keys).size, keys.length);
      assert.equal(new Set(deck.questions.map((q) => q.questionId)).size, keys.length);
      deck.questions.forEach((q, i) => {
        assert.equal(q.index, i);
        assert.equal(q.mode, o.mode);
        assert.equal(q.options.length, 3);
        assert.equal(new Set(q.options.map((x) => x.optionId)).size, 3);
        assert.equal(new Set(q.options.map((x) => x.code)).size, 3);
        assert.equal(new Set(q.options.map((x) => x.label)).size, 3);
        assert.equal(q.options.filter((x) => x.optionId === q.answerOptionId).length, 1);
        for (const x of q.options) assert.match(x.optionId, /^o[0-9a-z]{3}$/);
        assert.ok(q.explanation && q.reviewText === q.explanation);
      });
    }
  }
});

test('덱 크기: 속성 모드 40, 역할 모드 = 역할 문항 수', () => {
  assert.equal(buildDeck(bundle, { mode: 'principle_match', seed: 's' }).questions.length, 40);
  assert.equal(buildDeck(bundle, { mode: 'attribute_rush', seed: 's' }).questions.length, 40);
  assert.equal(buildDeck(bundle, { mode: 'role_decoder', seed: 's' }).questions.length, 12);
});

test('optionId는 코드에서 파생되지 않는다(시드마다 다르고 코드를 포함하지 않음)', () => {
  const a = buildDeck(bundle, { mode: 'principle_match', seed: 'x1' });
  const b = buildDeck(bundle, { mode: 'principle_match', seed: 'x2' });
  const idOf = (deck, attr) => {
    const q = deck.questions.find((q) => q.attributeId === attr);
    return q.answerOptionId;
  };
  let differ = 0;
  for (const attr of bundle.attributeById.keys()) if (idOf(a, attr) !== idOf(b, attr)) differ++;
  assert.ok(differ > 30);
  for (const q of a.questions) for (const o of q.options) assert.ok(!o.optionId.toUpperCase().includes(o.code));
  // 정답 위치도 고정되지 않는다
  const positions = new Set(a.questions.map((q) => q.options.findIndex((o) => o.optionId === q.answerOptionId)));
  assert.equal(positions.size, 3);
});

test('principle_match: prompt=속성명, 보기=원칙 "shortTitle (코드)"', () => {
  const deck = buildDeck(bundle, { mode: 'principle_match', seed: 'pm' });
  for (const q of deck.questions) {
    const a = bundle.attributeById.get(q.attributeId);
    const p = bundle.principleById.get(a.principleId);
    assert.equal(q.prompt, a.title);
    assert.equal(q.principleId, p.id);
    assert.ok(!q.prompt.includes(a.id));
    for (const o of q.options) assert.equal(o.label, `${bundle.principleById.get(o.code).shortTitle} (${o.code})`);
    assert.equal(q.options.find((o) => o.optionId === q.answerOptionId).code, p.id);
    assert.equal(q.explanation, `「${a.title}」(${a.id})은 ${p.number}. ${p.shortTitle}(${p.id}) 원칙의 속성입니다. ${a.definition}`);
    assert.deepEqual(q.promptMeta, {});
  }
});

test('shortTitle이 없으면 영문명으로 표시', () => {
  const fw = synFramework();
  fw.principles.forEach((p) => delete p.shortTitle);
  const b = buildBundle(fw, synRoles());
  const q = buildDeck(b, { mode: 'principle_match', seed: 'e' }).questions[0];
  for (const o of q.options) assert.equal(o.label, `${b.principleById.get(o.code).english} (${o.code})`);
});

test('attribute_rush normal: 같은 원칙 우선, RC·DM·PA도 보기 3개', () => {
  for (const seed of ['r1', 'r2', 'r3']) {
    const deck = buildDeck(bundle, { mode: 'attribute_rush', difficulty: 'normal', seed });
    for (const q of deck.questions) {
      const a = bundle.attributeById.get(q.attributeId);
      const siblings = [...bundle.attributeById.values()].filter((x) => x.principleId === a.principleId).length - 1;
      const same = q.options.filter((o) => o.code !== a.id && bundle.attributeById.get(o.code).principleId === a.principleId).length;
      assert.equal(same, Math.min(2, siblings), `${a.id}`);
      assert.equal(q.options.length, 3);
      for (const o of q.options) assert.equal(o.label, `${bundle.attributeById.get(o.code).title} (${o.code})`);
      assert.equal(q.explanation, `${a.id} ${a.title}: ${a.definition}`);
    }
    for (const id of ['RC1', 'RC2', 'DM1', 'DM2', 'DM3', 'PA1']) {
      assert.equal(deck.questions.find((q) => q.attributeId === id).options.length, 3);
    }
  }
});

test('attribute_rush easy: 보기 오답은 다른 원칙(서로 다른 원칙)에서', () => {
  const deck = buildDeck(bundle, { mode: 'attribute_rush', difficulty: 'easy', seed: 'easy' });
  for (const q of deck.questions) {
    const p = bundle.attributeById.get(q.attributeId).principleId;
    const ps = q.options.map((o) => bundle.attributeById.get(o.code).principleId);
    assert.equal(new Set(ps).size, 3);
    assert.equal(ps.filter((x) => x === p).length, 1);
  }
});

test('attribute_rush: 정의에 속성명·코드가 있으면 ○○로 가린다 (summary 우선)', () => {
  const fw = synFramework();
  const a0 = fw.principles[7].attributes[3]; // PI4
  a0.definition = `[합성 테스트 문장] ${a0.title.replace(' ', '  ')} 및 ${a0.id} 관련 가상 설명입니다.`;
  const a1 = fw.principles[8].attributes[0]; // RC1
  a1.summary = `[합성 요약] ${a1.title}을 포함한 승인 요약`;
  const b = buildBundle(fw, synRoles());
  const deck = buildDeck(b, { mode: 'attribute_rush', seed: 'mask' });
  const q0 = deck.questions.find((q) => q.attributeId === 'PI4');
  assert.ok(!q0.prompt.includes(a0.title) && !q0.prompt.includes('PI4'));
  assert.equal((q0.prompt.match(/○○/g) ?? []).length, 2);
  assert.ok(q0.explanation.includes(a0.definition), '해설은 원문 그대로');
  const q1 = deck.questions.find((q) => q.attributeId === 'RC1');
  assert.equal(q1.prompt, `[합성 요약] ${MASK}을 포함한 승인 요약`);
});

test('maskAnswer: 띄어쓰기 차이 무시, 더 긴 코드는 건드리지 않음', () => {
  assert.equal(maskAnswer('가나다라 설명', '가나 다라', 'XX1'), `${MASK} 설명`);
  assert.equal(maskAnswer('XX1 그리고 XX10', '없는말', 'XX1'), `${MASK} 그리고 XX10`);
  assert.equal(maskAnswer('(a+b) 포함', '(a+b)', null), `${MASK} 포함`);
});

test('role_decoder: prompt·promptMeta·보기=optionPrincipleIds', () => {
  const deck = buildDeck(bundle, { mode: 'role_decoder', seed: 'rd' });
  const byId = new Map(bundle.roleQuestions.questions.map((q) => [q.id, q]));
  for (const q of deck.questions) {
    const src = byId.get(q.sourceRef.roleQuestionId);
    assert.equal(q.prompt, src.prompt);
    assert.deepEqual(q.promptMeta, { role: src.role, roleLabel: ROLE_LABELS[src.role] });
    assert.deepEqual(q.options.map((o) => o.code).sort(), [...src.optionPrincipleIds].sort());
    assert.equal(q.options.find((o) => o.optionId === q.answerOptionId).code, src.answerPrincipleId);
    assert.equal(q.attributeId, null);
    assert.equal(q.principleId, src.answerPrincipleId);
    assert.equal(q.explanation, src.explanation);
  }
  assert.deepEqual(ROLE_LABELS, { senior: '고급관리자', middle: '중간관리자', junior: '초급관리자', employee: '종사자' });
});

test('필터: principleIds·roles', () => {
  const pm = buildDeck(bundle, { mode: 'principle_match', filters: { principleIds: ['RC', 'LA'] }, seed: 'f' });
  assert.equal(pm.questions.length, 10);
  assert.ok(pm.questions.every((q) => ['RC', 'LA'].includes(q.principleId)));
  assert.deepEqual(pm.filters, { principleIds: ['LA', 'RC'] });
  const ar = buildDeck(bundle, { mode: 'attribute_rush', filters: { principleIds: ['RC'] }, seed: 'f' });
  assert.equal(ar.questions.length, 2);
  assert.ok(ar.questions.every((q) => q.options.length === 3));
  const rd = buildDeck(bundle, { mode: 'role_decoder', filters: { roles: ['junior'] }, seed: 'f' });
  assert.ok(rd.questions.length > 0 && rd.questions.every((q) => q.promptMeta.role === 'junior'));
  const rd2 = buildDeck(bundle, { mode: 'role_decoder', filters: { roles: ['senior', 'employee'], principleIds: ['RC'] }, seed: 'f' });
  assert.ok(rd2.questions.length > 0 && rd2.questions.every((q) => q.principleId === 'RC' && ['senior', 'employee'].includes(q.promptMeta.role)));
  // 빈 배열은 필터 없음
  assert.equal(buildDeck(bundle, { mode: 'principle_match', filters: { principleIds: [] }, seed: 'f' }).questions.length, 40);
});

test('필터 결과가 비거나 모드·난이도·필터가 잘못되면 throw', () => {
  assert.throws(() => buildDeck(bundle, { mode: 'role_decoder', filters: { roles: ['senior'], principleIds: ['WP'] }, seed: 's' }), (e) => e instanceof DeckError && e.code === 'EMPTY_DECK');
  assert.throws(() => buildDeck(bundle, { mode: 'nope', seed: 's' }), (e) => e.code === 'UNKNOWN_MODE');
  assert.throws(() => buildDeck(bundle, { mode: 'attribute_rush', difficulty: 'hard', seed: 's' }), (e) => e.code === 'UNKNOWN_DIFFICULTY');
  assert.throws(() => buildDeck(bundle, { mode: 'principle_match', filters: { principleIds: ['ZZ'] }, seed: 's' }), (e) => e.code === 'BAD_FILTER');
  assert.throws(() => buildDeck(bundle, { mode: 'role_decoder', filters: { roles: ['ceo'] }, seed: 's' }), (e) => e.code === 'BAD_FILTER');
  assert.throws(() => buildDeck(bundle, { mode: 'principle_match' }), (e) => e.code === 'NO_SEED');
});

test('publicQuestion: 정답·해설·원칙·속성·출처 키가 전혀 없다', () => {
  const FORBIDDEN = ['answerOptionId', 'explanation', 'reviewText', 'principleId', 'attributeId', 'sourceRef', 'excerptCue', 'roleQuestionId'];
  for (const o of ALL) {
    const deck = buildDeck(bundle, { ...o, seed: 'pub' });
    for (const q of deck.questions) {
      const pub = publicQuestion(q);
      assert.deepEqual(Object.keys(pub).sort(), ['index', 'mode', 'options', 'prompt', 'promptMeta', 'questionId']);
      const json = JSON.stringify(pub);
      for (const k of FORBIDDEN) assert.ok(!json.includes(`"${k}"`), `${k} 노출`);
      assert.ok(!json.includes(q.explanation));
      for (const opt of pub.options) assert.deepEqual(Object.keys(opt).sort(), ['code', 'label', 'optionId']);
      // 원본 변경 방지(복사본)
      pub.options[0].label = 'X';
      assert.notEqual(q.options[0].label, 'X');
    }
  }
});

test('deckId·contentVersion·total 메타', () => {
  const d = buildDeck(bundle, { mode: 'role_decoder', seed: 'meta' });
  assert.match(d.deckId, /^d[0-9a-f]{12}$/);
  assert.equal(d.contentVersion, bundle.version);
  assert.equal(d.contentLabel, bundle.label);
  assert.equal(d.total, d.questions.length);
  assert.notEqual(d.deckId, buildDeck(bundle, { mode: 'role_decoder', seed: 'meta2' }).deckId);
});
