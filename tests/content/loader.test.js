import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync } from 'node:fs';
import {
  loadContent,
  buildBundle,
  validateFramework,
  validateRoleQuestions,
  ContentError,
  resolveContentDir,
  REPO_ROOT,
  LABEL_SYNTHETIC,
  LABEL_REVIEW,
} from '../../server/content/loader.js';
import { synFramework, synRoles, SYN_DIR, PRIV_DIR } from './_helpers.js';

const paths = (res) => res.issues.map((i) => i.path);

test('합성 콘텐츠 로드: 버전·상태·라벨·맵', () => {
  const b = loadContent({ dir: 'content/synthetic' });
  assert.equal(b.synthetic, true);
  assert.equal(b.status, 'review');
  assert.equal(b.label, LABEL_SYNTHETIC);
  assert.equal(b.version, 'fw-synthetic-2027-01-02+role-synthetic-2027-01-02');
  assert.equal(b.principleById.size, 10);
  assert.equal(b.attributeById.size, 40);
  assert.equal(b.attributeById.get('RC2').principleId, 'RC');
  assert.equal(b.roleQuestions.questions.length, 12);
  assert.ok(Object.isFrozen(b.framework.principles[0].attributes[0]));
});

test('유효한 합성 데이터는 검증 통과', () => {
  assert.deepEqual(validateFramework(synFramework()), { ok: true, issues: [] });
  assert.deepEqual(validateRoleQuestions(synRoles(), synFramework()), { ok: true, issues: [] });
});

test('디렉터리 선택: 명시 dir은 저장소 루트 기준, CONTENT_DIR 우선, 없으면 private → synthetic', () => {
  assert.equal(resolveContentDir('content/synthetic'), SYN_DIR);
  const saved = process.env.CONTENT_DIR;
  try {
    process.env.CONTENT_DIR = 'content/synthetic';
    assert.equal(resolveContentDir(), SYN_DIR);
    delete process.env.CONTENT_DIR;
    const expected = existsSync(path.join(PRIV_DIR, 'framework.json')) ? PRIV_DIR : SYN_DIR;
    assert.equal(resolveContentDir(), expected);
    assert.ok(resolveContentDir().startsWith(REPO_ROOT));
  } finally {
    if (saved === undefined) delete process.env.CONTENT_DIR;
    else process.env.CONTENT_DIR = saved;
  }
});

test('없는 폴더는 ContentError', () => {
  assert.throws(() => loadContent({ dir: 'content/__nope__' }), ContentError);
});

// ---- framework 부정 테스트 ----
test('속성 수가 틀리면 거부', () => {
  const fw = synFramework();
  fw.principles[3].attributes.pop(); // LA 8→7
  const r = validateFramework(fw);
  assert.equal(r.ok, false);
  assert.ok(paths(r).includes('$.principles[3].attributes'));
  assert.ok(r.issues.some((i) => i.message.includes('40')));
});

test('원칙 수·순서가 틀리면 거부', () => {
  const fw = synFramework();
  [fw.principles[0], fw.principles[1]] = [fw.principles[1], fw.principles[0]];
  assert.equal(validateFramework(fw).ok, false);
  const fw2 = synFramework();
  fw2.principles.pop();
  assert.equal(validateFramework(fw2).ok, false);
});

test('속성 ID 중복·비연속이면 거부', () => {
  const fw = synFramework();
  fw.principles[1].attributes[1].id = 'QA1';
  const r = validateFramework(fw);
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.message.includes('중복')));
});

test('속성 제목 중복이면 거부', () => {
  const fw = synFramework();
  fw.principles[2].attributes[0].title = fw.principles[5].attributes[0].title;
  assert.ok(validateFramework(fw).issues.some((i) => i.path === '$.principles[5].attributes[0].title'));
});

test('빈 문자열·공백 문자열은 거부', () => {
  const fw = synFramework();
  fw.principles[0].attributes[0].title = '';
  fw.principles[0].attributes[1].definition = '  ';
  fw.principles[0].english = '';
  const r = validateFramework(fw);
  assert.ok(paths(r).includes('$.principles[0].attributes[0].title'));
  assert.ok(paths(r).includes('$.principles[0].attributes[1].definition'));
  assert.ok(paths(r).includes('$.principles[0].english'));
});

test('허용되지 않은 필드·잘못된 contentVersion은 거부', () => {
  const fw = synFramework();
  fw.principles[0].attributes[0].answer = 'x';
  fw.contentVersion.status = 'final';
  const r = validateFramework(fw);
  assert.ok(paths(r).includes('$.principles[0].attributes[0].answer'));
  assert.ok(paths(r).includes('$.contentVersion.status'));
  const fw2 = synFramework();
  fw2.contentVersion.status = 'approved';
  assert.equal(validateFramework(fw2).ok, false, '승인 상태에는 승인자·승인일 필요');
});

// ---- role_questions 부정 테스트 ----
function roleIssue(mutate) {
  const rq = synRoles();
  mutate(rq.questions[0], rq);
  return validateRoleQuestions(rq, synFramework());
}

test('보기에 정답이 없으면 거부', () => {
  const r = roleIssue((q) => (q.optionPrincipleIds = ['QA', 'WE', 'RC']));
  assert.ok(r.issues.some((i) => i.path === '$.questions[0].optionPrincipleIds' && i.message.includes('정답')));
});

test('보기 수가 3개가 아니거나 중복이면 거부', () => {
  assert.equal(roleIssue((q) => (q.optionPrincipleIds = ['PA', 'WE'])).ok, false);
  assert.equal(roleIssue((q) => (q.optionPrincipleIds = ['PA', 'WE', 'RC', 'QA'])).ok, false);
  assert.equal(roleIssue((q) => (q.optionPrincipleIds = ['PA', 'PA', 'RC'])).ok, false);
});

test('attributeId가 null이 아니면 거부', () => {
  const r = roleIssue((q) => (q.attributeId = 'PA1'));
  assert.ok(paths(r).includes('$.questions[0].attributeId'));
  assert.equal(roleIssue((q) => delete q.attributeId).ok, false);
});

test('sourceRef가 정답 원칙·role과 다르면 거부', () => {
  assert.ok(paths(roleIssue((q) => (q.sourceRef.principleId = 'WE'))).includes('$.questions[0].sourceRef.principleId'));
  assert.ok(paths(roleIssue((q) => (q.sourceRef.role = 'junior'))).includes('$.questions[0].sourceRef.role'));
  assert.equal(roleIssue((q) => (q.sourceRef.excerptCue = '')).ok, false);
});

test('알 수 없는 원칙·role은 거부', () => {
  assert.ok(paths(roleIssue((q) => (q.optionPrincipleIds[1] = 'ZZ'))).includes('$.questions[0].optionPrincipleIds[1]'));
  assert.equal(roleIssue((q) => { q.answerPrincipleId = 'ZZ'; q.sourceRef.principleId = 'ZZ'; }).ok, false);
  assert.ok(paths(roleIssue((q) => (q.role = 'ceo'))).includes('$.questions[0].role'));
});

test('문항 ID 중복·prompt 중복·빈 문자열은 거부', () => {
  assert.ok(roleIssue((q, rq) => (q.id = rq.questions[1].id)).issues.some((i) => i.message.includes('ID가 중복')));
  assert.ok(roleIssue((q, rq) => (q.prompt = rq.questions[1].prompt)).issues.some((i) => i.message.includes('중복')));
  assert.equal(roleIssue((q) => (q.explanation = '')).ok, false);
  assert.equal(roleIssue((q) => (q.reviewStatus = 'ok')).ok, false);
});

test('buildBundle은 문제를 모아 ContentError(issues)로 던진다', () => {
  const fw = synFramework();
  fw.principles[0].attributes[0].title = '';
  const rq = synRoles();
  rq.questions[0].attributeId = 'X';
  try {
    buildBundle(fw, rq);
    assert.fail('throw 기대');
  } catch (e) {
    assert.ok(e instanceof ContentError);
    assert.equal(e.code, 'CONTENT_INVALID');
    assert.ok(e.issues.some((i) => i.path.startsWith('framework:')));
    assert.ok(e.issues.some((i) => i.path.startsWith('role_questions:')));
  }
});

// ---- 기존 형식·라벨·production ----
test('기존 planning-docs 형식(contentVersion 없음)은 review·비합성으로 읽는다', () => {
  const fw = synFramework();
  const rq = synRoles();
  delete fw.contentVersion;
  fw.source = { title: 'legacy' };
  fw.principles.forEach((p) => { delete p.shortTitle; p.attributes.forEach((a) => delete a.summary); });
  delete rq.contentVersion;
  rq.source = 'legacy';
  rq.status = 'review_required';
  rq.questions.forEach((q) => delete q.reviewStatus);
  const b = buildBundle(fw, rq);
  assert.equal(b.status, 'review');
  assert.equal(b.synthetic, false);
  assert.equal(b.label, LABEL_REVIEW);
  assert.match(b.version, /^fw-legacy-[0-9a-f]{8}\+role-legacy-[0-9a-f]{8}$/);
  assert.equal(b.framework.principles[0].shortTitle, null);
  assert.equal(b.framework.principles[0].attributes[0].summary, null);
  assert.equal(b.roleQuestions.questions[0].reviewStatus, 'review');
});

function approved(fw, rq, { synthetic = false } = {}) {
  for (const d of [fw, rq]) {
    Object.assign(d.contentVersion, { status: 'approved', synthetic, approvedBy: '콘텐츠 관리자', approvedAt: '2027-01-10' });
  }
  rq.questions.forEach((q) => (q.reviewStatus = 'approved'));
}

test('라벨: 승인·비합성이면 빈 문자열', () => {
  const fw = synFramework();
  const rq = synRoles();
  approved(fw, rq);
  const b = buildBundle(fw, rq, { releaseProfile: 'production' });
  assert.equal(b.label, '');
  assert.equal(b.status, 'approved');
});

test('production 프로필은 합성 데이터를 거부한다', () => {
  assert.throws(() => loadContent({ dir: 'content/synthetic', releaseProfile: 'production' }), ContentError);
  const fw = synFramework();
  const rq = synRoles();
  approved(fw, rq, { synthetic: true });
  assert.throws(() => buildBundle(fw, rq, { releaseProfile: 'production' }), (e) => e instanceof ContentError && e.issues.some((i) => i.message.includes('합성')));
});

test('production 프로필은 review 상태·미승인 문항을 거부한다', () => {
  const fw = synFramework();
  const rq = synRoles();
  fw.contentVersion.synthetic = false;
  rq.contentVersion.synthetic = false;
  assert.throws(() => buildBundle(fw, rq, { releaseProfile: 'production' }), ContentError);
  approved(fw, rq);
  rq.questions[3].reviewStatus = 'review';
  assert.throws(() => buildBundle(fw, rq, { releaseProfile: 'production' }), (e) => e.issues.some((i) => i.message.includes(rq.questions[3].id)));
  // preview에서는 허용
  assert.equal(buildBundle(fw, rq, { releaseProfile: 'preview' }).label, '');
});
