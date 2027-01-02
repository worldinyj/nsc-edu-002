// 실제(비공개) 콘텐츠 검사. content/private/framework.json이 없으면(공개 CI 등) 건너뛴다.
// 실제 문구는 출력하지 않는다: 실패 메시지에는 ID만 넣는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { loadContent, validateFramework, validateRoleQuestions, ContentError, LABEL_REVIEW } from '../../server/content/loader.js';
import { MODES, DIFFICULTIES, buildDeck, publicQuestion } from '../../server/engine/deck.js';
import { PRIV_DIR, readJson, schema, schemaErrors } from './_helpers.js';

const present = existsSync(path.join(PRIV_DIR, 'framework.json'));

test('실제 콘텐츠(content/private) 검증', { skip: present ? false : 'content/private/framework.json 없음' }, async (t) => {
  const fw = readJson(path.join(PRIV_DIR, 'framework.json'));
  const rq = readJson(path.join(PRIV_DIR, 'role_questions.json'));

  await t.test('구조 검증·스키마 통과 (문제 경로만 보고)', () => {
    assert.deepEqual(validateFramework(fw).issues.map((i) => i.path), []);
    assert.deepEqual(validateRoleQuestions(rq, fw).issues.map((i) => i.path), []);
    assert.deepEqual(schemaErrors(schema('framework.schema.json'), fw), []);
    assert.deepEqual(schemaErrors(schema('role_questions.schema.json'), rq), []);
  });

  await t.test('개수 PA3 QA4 CO4 LA8 DM3 WE4 CL4 PI4 RC2 WP4 = 40, 역할 문항 21', () => {
    const counts = fw.principles.map((p) => `${p.id}${p.attributes.length}`).join(' ');
    assert.equal(counts, 'PA3 QA4 CO4 LA8 DM3 WE4 CL4 PI4 RC2 WP4');
    assert.equal(rq.questions.length, 21);
  });

  await t.test('DM2·DM3 속성명', () => {
    const dm = fw.principles.find((p) => p.id === 'DM');
    assert.ok(dm.attributes.find((a) => a.id === 'DM2').title === '보수적 성향', 'DM2 제목 불일치');
    assert.ok(dm.attributes.find((a) => a.id === 'DM3').title === '의사결정 책임', 'DM3 제목 불일치');
  });

  await t.test('버전 메타·shortTitle 색인', () => {
    assert.equal(fw.contentVersion.id, 'fw-2026-12-31-r1');
    assert.equal(rq.contentVersion.id, 'role-2026-12-31-r1');
    for (const d of [fw, rq]) {
      assert.equal(d.contentVersion.synthetic, false);
      assert.equal(d.contentVersion.status, 'review');
      assert.equal(d.contentVersion.approvedBy, null);
    }
    // shortTitle 값 자체는 공개 저장소에 두지 않는다: 존재·중복 없음만 확인
    for (const p of fw.principles) assert.ok(typeof p.shortTitle === 'string' && p.shortTitle.trim().length > 0, `${p.id} shortTitle 없음`);
    assert.equal(new Set(fw.principles.map((p) => p.shortTitle)).size, 10);
    for (const p of fw.principles) for (const a of p.attributes) assert.ok(a.summary === null, `${a.id} summary`);
    for (const q of rq.questions) assert.ok(q.reviewStatus === 'review' && q.attributeId === null, q.id);
  });

  await t.test('원본 파일과 원문 필드가 동일 (/home/claude/private-content가 있을 때)', (tt) => {
    const origDir = '/home/claude/private-content';
    if (!existsSync(path.join(origDir, 'framework.json'))) return tt.skip('원본 없음');
    const ofw = readJson(path.join(origDir, 'framework.json'));
    const orq = readJson(path.join(origDir, 'role_questions.json'));
    ofw.principles.forEach((p, i) => {
      const q = fw.principles[i];
      assert.ok(p.id === q.id && p.title === q.title && p.english === q.english, `${p.id} 원칙 원문 변경`);
      p.attributes.forEach((a, j) => {
        const b = q.attributes[j];
        assert.ok(a.id === b.id && a.title === b.title && a.definition === b.definition, `${a.id} 원문 변경`);
      });
    });
    orq.questions.forEach((q, i) => {
      for (const k of Object.keys(q)) assert.ok(JSON.stringify(q[k]) === JSON.stringify(rq.questions[i][k]), `${q.id}.${k} 변경`);
    });
  });

  await t.test('로더: 검토용 라벨, production 거부', () => {
    const b = loadContent({ dir: PRIV_DIR, releaseProfile: 'preview' });
    assert.equal(b.label, LABEL_REVIEW);
    assert.equal(b.synthetic, false);
    assert.throws(() => loadContent({ dir: PRIV_DIR, releaseProfile: 'production' }), ContentError);
  });

  await t.test('3모드 × 난이도 덱 생성, 정답 단서 마스킹', () => {
    const b = loadContent({ dir: PRIV_DIR, releaseProfile: 'preview' });
    for (const mode of MODES) {
      for (const difficulty of DIFFICULTIES) {
        const deck = buildDeck(b, { mode, difficulty, seed: 'private-check' });
        assert.equal(deck.questions.length, mode === 'role_decoder' ? 21 : 40);
        for (const q of deck.questions) {
          assert.ok(q.options.length === 3 && q.options.filter((o) => o.optionId === q.answerOptionId).length === 1, q.questionId);
          const json = JSON.stringify(publicQuestion(q));
          assert.ok(!json.includes('"answerOptionId"') && !json.includes('"explanation"'), q.questionId);
          if (mode === 'attribute_rush') {
            const a = b.attributeById.get(q.attributeId);
            assert.ok(!q.prompt.replace(/\s+/g, '').includes(a.title.replace(/\s+/g, '')), `${a.id} 정답 노출`);
          }
        }
      }
    }
  });
});
