// 승인판 만들기 CLI(SB-05): 전 항목 승인일 때만, 같은 판의 검토일 때만, 합성이 아닐 때만, git 무시 위치에만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { approveContent, ApprovalError } from '../../scripts/approve-content.js';
import { loadContent } from '../../server/content/loader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SYN = path.join(ROOT, 'content', 'synthetic');

/** 합성 콘텐츠를 임시 폴더에 복사하고, 시험용으로만 synthetic=false로 바꾼다(문구는 여전히 [합성]). */
function fixture({ synthetic = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb60-approve-'));
  for (const f of ['framework.json', 'role_questions.json']) {
    const obj = JSON.parse(fs.readFileSync(path.join(SYN, f), 'utf8'));
    obj.contentVersion.synthetic = synthetic;
    fs.writeFileSync(path.join(dir, 'src-' + f), JSON.stringify(obj));
  }
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  for (const f of ['framework.json', 'role_questions.json']) fs.renameSync(path.join(dir, 'src-' + f), path.join(src, f));
  const bundle = loadContent({ dir: src, releaseProfile: 'preview' });
  const ids = [...bundle.framework.principles.flatMap((p) => p.attributes.map((a) => a.id)), ...bundle.roleQuestions.questions.map((q) => q.id)];
  const writeReview = (mutate = (x) => x, version = bundle.version) => {
    const file = path.join(dir, `review-${Math.random().toString(36).slice(2)}.json`);
    const items = ids.map((id) => ({ itemId: id, decision: 'approve', note: '', autoHints: '' }));
    fs.writeFileSync(file, JSON.stringify({ kind: 'sb60-content-review', contentVersion: version, exportedAt: '2027-01-02T00:00:00Z', items: mutate(items) }));
    return file;
  };
  return { dir, src, bundle, ids, writeReview };
}

test('전 항목 승인 → 승인판 생성, production 프로필로 읽힘, 원본은 그대로', () => {
  const f = fixture();
  const before = fs.readFileSync(path.join(f.src, 'framework.json'), 'utf8');
  const out = path.join(f.dir, 'approved');
  const { record } = approveContent({ from: f.src, review: f.writeReview((xs) => (xs[0].note = '표현 확인함', xs)), approver: '콘텐츠 관리자', date: '2027-01-15', out });
  assert.equal(fs.readFileSync(path.join(f.src, 'framework.json'), 'utf8'), before);
  const b = loadContent({ dir: out, releaseProfile: 'production' });
  assert.equal(b.status, 'approved');
  assert.equal(b.label, '');
  assert.equal(b.contentVersions.framework.id, `${f.bundle.contentVersions.framework.id}-approved-2027-01-15`);
  assert.equal(record.counts.attributes, 40);
  assert.equal(record.counts.roleQuestions, f.bundle.roleQuestions.questions.length);
  assert.equal(record.notes.length, 1);
  assert.match(record.reviewSha256, /^[0-9a-f]{64}$/);
  assert.ok(fs.existsSync(path.join(out, 'APPROVAL_RECORD.json')));
});

test('수정 필요·보류·미선택이 하나라도 있으면 거부하고 아무것도 쓰지 않음', () => {
  const f = fixture();
  for (const mutate of [(xs) => ((xs[3].decision = 'revise'), xs), (xs) => ((xs[5].decision = 'hold'), xs), (xs) => xs.slice(1), (xs) => ((xs[0].decision = ''), xs)]) {
    const out = path.join(f.dir, 'nope-' + Math.random().toString(36).slice(2));
    assert.throws(() => approveContent({ from: f.src, review: f.writeReview(mutate), approver: '콘텐츠 관리자', out }), (e) => e instanceof ApprovalError && e.details.length >= 1);
    assert.equal(fs.existsSync(out), false);
  }
});

test('다른 판을 검토한 JSON·원본에 없는 항목은 거부', () => {
  const f = fixture();
  assert.throws(() => approveContent({ from: f.src, review: f.writeReview(undefined, 'fw-other+role-other'), approver: '콘텐츠 관리자', out: path.join(f.dir, 'x1') }), /검토한 판/);
  assert.throws(() => approveContent({ from: f.src, review: f.writeReview((xs) => [...xs, { itemId: 'ZZ-9', decision: 'approve' }]), approver: '콘텐츠 관리자', out: path.join(f.dir, 'x2') }), /원본에 없는 항목/);
});

test('합성 데이터는 승인 불가(코드 3), 이미 있는 폴더·git 추적 위치에는 쓰지 않음(코드 4)', () => {
  const syn = fixture({ synthetic: true });
  assert.throws(() => approveContent({ from: syn.src, review: syn.writeReview(), approver: '콘텐츠 관리자', out: path.join(syn.dir, 'a') }), (e) => e.code === 3);
  const f = fixture();
  assert.throws(() => approveContent({ from: f.src, review: f.writeReview(), approver: '콘텐츠 관리자', out: f.src }), /이미 있어요/);
  assert.throws(() => approveContent({ from: f.src, review: f.writeReview(), approver: '콘텐츠 관리자', out: path.join(ROOT, 'content', 'approved-should-not-exist') }), (e) => e.code === 4);
  assert.equal(fs.existsSync(path.join(ROOT, 'content', 'approved-should-not-exist')), false);
  assert.ok(approveContent({ from: f.src, review: f.writeReview(), approver: '콘텐츠 관리자', out: path.join(ROOT, 'content', 'private', `approved-test-${process.pid}`) }));
  fs.rmSync(path.join(ROOT, 'content', 'private', `approved-test-${process.pid}`), { recursive: true });
});
