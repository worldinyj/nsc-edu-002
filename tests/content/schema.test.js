import test from 'node:test';
import assert from 'node:assert/strict';
import { schema, synFramework, synRoles, schemaErrors } from './_helpers.js';
import { ATTRIBUTE_COUNTS, PRINCIPLE_ORDER } from '../../server/content/loader.js';

const fwSchema = schema('framework.schema.json');
const rqSchema = schema('role_questions.schema.json');

test('스키마 파일은 draft 2020-12 JSON Schema다', () => {
  for (const s of [fwSchema, rqSchema]) {
    assert.equal(s.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(s.type, 'object');
  }
});

test('합성 framework는 스키마를 만족한다', () => {
  assert.deepEqual(schemaErrors(fwSchema, synFramework()), []);
});

test('합성 role_questions는 스키마를 만족한다', () => {
  assert.deepEqual(schemaErrors(rqSchema, synRoles()), []);
});

test('스키마는 잘못된 속성 수·빈 문자열·null 아닌 attributeId를 거부한다', () => {
  const fw = synFramework();
  fw.principles[8].attributes.pop(); // RC 2→1
  assert.ok(schemaErrors(fwSchema, fw).length > 0);
  const fw2 = synFramework();
  fw2.principles[0].attributes[0].definition = '   ';
  assert.ok(schemaErrors(fwSchema, fw2).length > 0);
  const rq = synRoles();
  rq.questions[0].attributeId = 'PA1';
  assert.ok(schemaErrors(rqSchema, rq).length > 0);
});

test('합성 데이터는 합성 표시가 분명하고 구조는 실제와 같다', () => {
  const fw = synFramework();
  const rq = synRoles();
  for (const d of [fw, rq]) {
    assert.equal(d.contentVersion.synthetic, true);
    assert.equal(d.contentVersion.status, 'review');
  }
  assert.deepEqual(fw.principles.map((p) => p.id), PRINCIPLE_ORDER);
  for (const p of fw.principles) {
    assert.equal(p.attributes.length, ATTRIBUTE_COUNTS[p.id]);
    assert.match(p.title, /^\[합성\]/);
    assert.match(p.shortTitle, /^\[합성\]/);
    for (const a of p.attributes) {
      assert.match(a.title, /^\[합성\]/);
      assert.match(a.definition, /^\[합성 테스트 문장\]/);
      assert.equal(a.summary, null);
    }
  }
  for (const q of rq.questions) {
    assert.match(q.prompt, /^\[합성 테스트 문항/);
    assert.match(q.explanation, /^\[합성 해설/);
    assert.match(q.sourceRef.excerptCue, /^\[합성\]/);
    assert.equal(q.reviewStatus, 'review');
  }
  assert.deepEqual([...new Set(rq.questions.map((q) => q.role))].sort(), ['employee', 'junior', 'middle', 'senior']);
  assert.ok(new Set(rq.questions.map((q) => q.answerPrincipleId)).size >= 5);
});
