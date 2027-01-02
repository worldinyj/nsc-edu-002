#!/usr/bin/env node
// 콘텐츠 승인판 만들기(SB-05). 화면에는 게시 버튼을 두지 않고, 콘텐츠 담당자가 관리자 검토 화면에서
// 내보낸 검토 JSON(review-*.json)을 근거로 승인판 폴더를 새로 만든다. 원본 폴더는 바꾸지 않는다.
//
// 조건(하나라도 어기면 아무것도 쓰지 않고 종료):
//  - 원본이 검증을 통과하고 합성 데이터가 아니어야 함
//  - 검토 JSON의 contentVersion이 원본 버전과 같아야 함(다른 판을 검토한 의견은 거부)
//  - 40개 속성·모든 직급 문항이 빠짐없이 'approve'여야 함(수정 필요·보류·미선택이 하나라도 있으면 거부)
//  - 출력 폴더는 새 폴더이고 git이 무시하는 위치여야 함(공개 저장소에 실제 콘텐츠가 올라가지 않게)
//  - 결과물이 production 프로필 검증을 통과해야 함
//
// 사용: node scripts/approve-content.js --from content/private --review review.json \
//         --approver "콘텐츠 관리자(직책)" [--date 2027-01-15] --out content/private-approved
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadContent, buildBundle, ContentError } from '../server/content/loader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export class ApprovalError extends Error {
  constructor(message, details = [], code = 2) {
    super(message);
    this.details = details;
    this.code = code;
  }
}

function gitIgnored(p) {
  try {
    execFileSync('git', ['check-ignore', '-q', p], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch (e) {
    // 1 = 무시 안 됨, 128 = git 저장소 밖(무시 여부와 관계없이 저장소에 안 올라감)
    return e.status === 128;
  }
}

/** 승인판을 만든다. 성공 시 { outDir, record }. 실패 시 ApprovalError. */
export function approveContent({ from, review, approver, date, out, requireIgnored = true }) {
  if (!from || !review || !approver || !out) throw new ApprovalError('--from, --review, --approver, --out이 모두 필요합니다.');
  if (typeof approver !== 'string' || approver.trim().length < 2 || approver.length > 80) throw new ApprovalError('--approver는 2~80자여야 합니다.');
  const day = date || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ApprovalError('--date는 YYYY-MM-DD 형식이어야 합니다.');

  const fromDir = path.resolve(from);
  const outDir = path.resolve(out);
  if (fs.existsSync(outDir)) throw new ApprovalError(`출력 폴더가 이미 있어요: ${out}. 새 폴더 이름을 주세요.`);
  if (outDir === fromDir) throw new ApprovalError('출력 폴더는 원본과 달라야 합니다.');
  if (requireIgnored && !gitIgnored(outDir)) {
    throw new ApprovalError(`출력 폴더가 git 무시 대상이 아니에요: ${out}. 실제 콘텐츠가 공개 저장소에 올라가지 않도록 content/private/ 아래나 저장소 밖을 쓰세요.`, [], 4);
  }

  let bundle;
  try {
    bundle = loadContent({ dir: fromDir, releaseProfile: 'preview' });
  } catch (e) {
    if (e instanceof ContentError) throw new ApprovalError('원본 콘텐츠 검증 실패', e.issues || []);
    throw e;
  }
  if (bundle.synthetic) throw new ApprovalError('합성 데이터는 승인할 수 없어요.', [], 3);

  const reviewText = fs.readFileSync(path.resolve(review), 'utf8');
  let rv;
  try {
    rv = JSON.parse(reviewText);
  } catch {
    throw new ApprovalError('검토 JSON을 읽지 못했어요.');
  }
  if (rv?.kind !== 'sb60-content-review' || !Array.isArray(rv.items)) throw new ApprovalError('관리자 검토 화면에서 내보낸 JSON이 아니에요(kind 불일치).');
  if (rv.contentVersion !== bundle.version) {
    throw new ApprovalError(`검토한 판(${rv.contentVersion})과 원본 판(${bundle.version})이 달라요. 원본으로 다시 검토해 주세요.`);
  }

  const fwRaw = JSON.parse(fs.readFileSync(path.join(fromDir, 'framework.json'), 'utf8'));
  const rqRaw = JSON.parse(fs.readFileSync(path.join(fromDir, 'role_questions.json'), 'utf8'));
  const itemIds = [...fwRaw.principles.flatMap((p) => p.attributes.map((a) => a.id)), ...rqRaw.questions.map((q) => q.id)];
  const decisions = new Map(rv.items.map((x) => [x.itemId, x]));
  const notApproved = [];
  for (const id of itemIds) {
    const d = decisions.get(id);
    if (!d || d.decision !== 'approve') notApproved.push({ path: id, message: d?.decision ? `결정: ${d.decision}${d.note ? ` · ${d.note}` : ''}` : '결정 없음' });
  }
  const unknown = rv.items.filter((x) => !itemIds.includes(x.itemId)).map((x) => ({ path: x.itemId, message: '원본에 없는 항목' }));
  if (notApproved.length || unknown.length) {
    throw new ApprovalError(`승인되지 않은 항목이 ${notApproved.length}개 있어요${unknown.length ? `, 원본에 없는 항목 ${unknown.length}개` : ''}. 모두 '승인 제안'이어야 승인판을 만들 수 있어요.`, [...notApproved, ...unknown]);
  }

  const reviewSha = createHash('sha256').update(reviewText).digest('hex');
  const stamp = (cv, prefix) => ({
    ...(cv || {}),
    id: `${(cv && cv.id) || `${prefix}-legacy`}-approved-${day}`,
    status: 'approved',
    synthetic: false,
    source: (cv && cv.source) || { title: '기존 planning-docs 판', type: 'internal', receivedAt: null, officialEdition: null },
    approvedBy: approver.trim(),
    approvedAt: day,
    note: `관리자 검토 JSON(sha256 ${reviewSha.slice(0, 16)}…)의 전 항목 승인 제안을 근거로 만든 승인판`,
  });
  const fwOut = { ...fwRaw, contentVersion: stamp(fwRaw.contentVersion, 'fw') };
  const rqOut = { ...rqRaw, contentVersion: stamp(rqRaw.contentVersion, 'role'), questions: rqRaw.questions.map((q) => ({ ...q, reviewStatus: 'approved' })) };
  // 기존 planning-docs 형식 호환 필드(status)가 있으면 승인 상태와 맞춘다
  if ('status' in rqOut) rqOut.status = 'approved';

  try {
    buildBundle(structuredClone(fwOut), structuredClone(rqOut), { releaseProfile: 'production' });
  } catch (e) {
    if (e instanceof ContentError) throw new ApprovalError('승인판이 production 검증을 통과하지 못했어요.', e.issues || []);
    throw e;
  }

  const record = {
    kind: 'sb60-content-approval',
    approvedBy: approver.trim(),
    approvedAt: day,
    from: bundle.version,
    to: `${fwOut.contentVersion.id}+${rqOut.contentVersion.id}`,
    reviewSha256: reviewSha,
    reviewExportedAt: rv.exportedAt || null,
    counts: { attributes: fwRaw.principles.reduce((n, p) => n + p.attributes.length, 0), roleQuestions: rqRaw.questions.length },
    notes: rv.items.filter((x) => x.note).map((x) => ({ itemId: x.itemId, note: x.note })),
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'framework.json'), JSON.stringify(fwOut, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'role_questions.json'), JSON.stringify(rqOut, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'APPROVAL_RECORD.json'), JSON.stringify(record, null, 2) + '\n');
  return { outDir, record };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  try {
    const { outDir, record } = approveContent(args);
    console.log(`승인판을 만들었어요: ${path.relative(process.cwd(), outDir) || outDir}`);
    console.log(`  ${record.from} → ${record.to}`);
    console.log(`  속성 ${record.counts.attributes}개 · 직급 문항 ${record.counts.roleQuestions}개 · 승인자 ${record.approvedBy} · ${record.approvedAt}`);
    console.log('  운영에서 쓰려면 CONTENT_DIR을 이 폴더로, RELEASE_PROFILE=production으로 설정하세요.');
  } catch (e) {
    if (!(e instanceof ApprovalError)) throw e;
    console.error(`승인판을 만들지 않았어요: ${e.message}`);
    for (const d of e.details.slice(0, 50)) console.error(`  - ${d.path}: ${d.message}`);
    if (e.details.length > 50) console.error(`  … 외 ${e.details.length - 50}건`);
    process.exit(e.code);
  }
}
