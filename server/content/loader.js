// SAFETY BLITZ 60 — 콘텐츠 로더·검증기 (TRD §3.1~§3.3, 트랙 A)
// 외부 의존성 없음. JSON Schema 파일(content/schema/*.schema.json)은 문서·계약용이며,
// 실제 검증은 아래 수작업 검증기가 같은 규칙으로 수행한다.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const PRINCIPLE_ORDER = Object.freeze(['PA', 'QA', 'CO', 'LA', 'DM', 'WE', 'CL', 'PI', 'RC', 'WP']);
export const ATTRIBUTE_COUNTS = Object.freeze({ PA: 3, QA: 4, CO: 4, LA: 8, DM: 3, WE: 4, CL: 4, PI: 4, RC: 2, WP: 4 });
export const TOTAL_ATTRIBUTES = 40;
export const ROLES = Object.freeze(['senior', 'middle', 'junior', 'employee']);
export const ROLE_LABELS = Object.freeze({ senior: '고급관리자', middle: '중간관리자', junior: '초급관리자', employee: '종사자' });
export const CONTENT_STATUSES = Object.freeze(['draft', 'review', 'approved', 'published']);
export const REVIEW_STATUSES = Object.freeze(['draft', 'review', 'approved']);

export const LABEL_SYNTHETIC = '합성 테스트 데이터 · 실제 교육 콘텐츠 아님';
export const LABEL_REVIEW = '검토용 콘텐츠 · 공식 승인 전';

const FRAMEWORK_FILE = 'framework.json';
const ROLE_FILE = 'role_questions.json';

export class ContentError extends Error {
  constructor(message, issues = []) {
    super(message);
    this.name = 'ContentError';
    this.code = 'CONTENT_INVALID';
    this.issues = issues;
  }
}

// ---------- 공통 도우미 ----------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyStr = (v) => typeof v === 'string' && v.trim().length > 0;

function makeCollector() {
  const issues = [];
  const add = (p, message) => issues.push({ path: p, message });
  return { issues, add };
}

function checkKeys(obj, allowed, p, add) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) add(`${p}.${k}`, `허용되지 않은 필드입니다: ${k}`);
  }
}

function checkStr(obj, key, p, add, { nullable = false, optional = false } = {}) {
  const v = obj[key];
  if (v === undefined) {
    if (!optional) add(`${p}.${key}`, '필수 필드가 없습니다.');
    return;
  }
  if (v === null) {
    if (!nullable) add(`${p}.${key}`, 'null일 수 없습니다.');
    return;
  }
  if (typeof v !== 'string') add(`${p}.${key}`, '문자열이어야 합니다.');
  else if (v.trim().length === 0) add(`${p}.${key}`, '빈 문자열은 허용되지 않습니다.');
}

function validateContentVersion(cv, p, add) {
  if (!isObj(cv)) {
    add(p, 'contentVersion은 객체여야 합니다.');
    return;
  }
  checkKeys(cv, ['id', 'status', 'synthetic', 'source', 'approvedBy', 'approvedAt', 'note'], p, add);
  checkStr(cv, 'id', p, add);
  if (!CONTENT_STATUSES.includes(cv.status)) add(`${p}.status`, `status는 ${CONTENT_STATUSES.join('|')} 중 하나여야 합니다.`);
  if (typeof cv.synthetic !== 'boolean') add(`${p}.synthetic`, 'synthetic은 true/false여야 합니다.');
  if (!isObj(cv.source)) add(`${p}.source`, 'source는 객체여야 합니다.');
  else {
    checkKeys(cv.source, ['title', 'type', 'receivedAt', 'officialEdition', 'note'], `${p}.source`, add);
    checkStr(cv.source, 'title', `${p}.source`, add);
    checkStr(cv.source, 'type', `${p}.source`, add);
    checkStr(cv.source, 'receivedAt', `${p}.source`, add, { nullable: true });
    checkStr(cv.source, 'officialEdition', `${p}.source`, add, { nullable: true });
    checkStr(cv.source, 'note', `${p}.source`, add, { optional: true, nullable: true });
  }
  checkStr(cv, 'approvedBy', p, add, { nullable: true });
  checkStr(cv, 'approvedAt', p, add, { nullable: true });
  checkStr(cv, 'note', p, add, { optional: true, nullable: true });
  if ((cv.status === 'approved' || cv.status === 'published') && (cv.approvedBy == null || cv.approvedAt == null)) {
    add(p, '승인(approved/published) 상태에는 approvedBy와 approvedAt이 필요합니다.');
  }
}

// ---------- framework ----------
export function validateFramework(obj) {
  const { issues, add } = makeCollector();
  if (!isObj(obj)) {
    add('$', 'framework는 JSON 객체여야 합니다.');
    return { ok: false, issues };
  }
  checkKeys(obj, ['schemaVersion', 'contentVersion', 'principles', 'source'], '$', add);
  checkStr(obj, 'schemaVersion', '$', add);
  if (obj.contentVersion !== undefined) validateContentVersion(obj.contentVersion, '$.contentVersion', add);
  else if (obj.source !== undefined && !isObj(obj.source)) add('$.source', '기존 형식의 source는 객체여야 합니다.');

  const principles = obj.principles;
  if (!Array.isArray(principles)) {
    add('$.principles', 'principles 배열이 필요합니다.');
    return { ok: false, issues };
  }
  if (principles.length !== PRINCIPLE_ORDER.length) {
    add('$.principles', `원칙은 ${PRINCIPLE_ORDER.length}개여야 합니다(현재 ${principles.length}개).`);
  }
  const seenAttrIds = new Set();
  const seenAttrTitles = new Map();
  const seenPrincipleTitles = new Set();
  const seenShortTitles = new Set();
  let total = 0;
  principles.forEach((pr, i) => {
    const p = `$.principles[${i}]`;
    if (!isObj(pr)) {
      add(p, '원칙은 객체여야 합니다.');
      return;
    }
    checkKeys(pr, ['id', 'number', 'shortTitle', 'title', 'english', 'attributes'], p, add);
    const expected = PRINCIPLE_ORDER[i];
    if (pr.id !== expected) add(`${p}.id`, `원칙 코드 순서가 맞지 않습니다(기대 ${expected ?? '없음'}, 현재 ${String(pr.id)}).`);
    if (pr.number !== i + 1) add(`${p}.number`, `number는 ${i + 1}이어야 합니다.`);
    checkStr(pr, 'title', p, add);
    checkStr(pr, 'english', p, add);
    checkStr(pr, 'shortTitle', p, add, { optional: true, nullable: true });
    if (isNonEmptyStr(pr.title)) {
      if (seenPrincipleTitles.has(pr.title)) add(`${p}.title`, '원칙 제목이 중복됩니다.');
      seenPrincipleTitles.add(pr.title);
    }
    if (isNonEmptyStr(pr.shortTitle)) {
      if (seenShortTitles.has(pr.shortTitle)) add(`${p}.shortTitle`, '원칙 짧은 이름이 중복됩니다.');
      seenShortTitles.add(pr.shortTitle);
    }
    if (!Array.isArray(pr.attributes)) {
      add(`${p}.attributes`, 'attributes 배열이 필요합니다.');
      return;
    }
    const want = ATTRIBUTE_COUNTS[pr.id];
    if (want !== undefined && pr.attributes.length !== want) {
      add(`${p}.attributes`, `${pr.id} 속성은 ${want}개여야 합니다(현재 ${pr.attributes.length}개).`);
    }
    total += pr.attributes.length;
    pr.attributes.forEach((a, j) => {
      const ap = `${p}.attributes[${j}]`;
      if (!isObj(a)) {
        add(ap, '속성은 객체여야 합니다.');
        return;
      }
      checkKeys(a, ['id', 'title', 'definition', 'summary'], ap, add);
      const wantId = `${pr.id}${j + 1}`;
      if (a.id !== wantId) add(`${ap}.id`, `속성 ID는 ${wantId}여야 합니다(현재 ${String(a.id)}).`);
      if (typeof a.id === 'string') {
        if (seenAttrIds.has(a.id)) add(`${ap}.id`, `속성 ID가 중복됩니다: ${a.id}`);
        seenAttrIds.add(a.id);
      }
      checkStr(a, 'title', ap, add);
      checkStr(a, 'definition', ap, add);
      checkStr(a, 'summary', ap, add, { optional: true, nullable: true });
      if (isNonEmptyStr(a.title)) {
        if (seenAttrTitles.has(a.title)) add(`${ap}.title`, `속성 제목이 중복됩니다(${seenAttrTitles.get(a.title)}와 동일).`);
        else seenAttrTitles.set(a.title, a.id);
      }
    });
  });
  if (total !== TOTAL_ATTRIBUTES) add('$.principles', `속성 합계는 ${TOTAL_ATTRIBUTES}개여야 합니다(현재 ${total}개).`);
  return { ok: issues.length === 0, issues };
}

// ---------- role questions ----------
export function validateRoleQuestions(obj, framework) {
  const { issues, add } = makeCollector();
  if (!isObj(obj)) {
    add('$', 'role_questions는 JSON 객체여야 합니다.');
    return { ok: false, issues };
  }
  // source/status/note: 기존 planning-docs 형식 호환
  checkKeys(obj, ['schemaVersion', 'contentVersion', 'questions', 'source', 'status', 'note'], '$', add);
  checkStr(obj, 'schemaVersion', '$', add);
  if (obj.contentVersion !== undefined) validateContentVersion(obj.contentVersion, '$.contentVersion', add);

  const principleIds = new Set(
    Array.isArray(framework?.principles) ? framework.principles.map((p) => p?.id).filter(Boolean) : PRINCIPLE_ORDER
  );
  const qs = obj.questions;
  if (!Array.isArray(qs)) {
    add('$.questions', 'questions 배열이 필요합니다.');
    return { ok: false, issues };
  }
  if (qs.length === 0) add('$.questions', '문항이 1개 이상 필요합니다.');
  const seenIds = new Set();
  const seenPrompts = new Map();
  qs.forEach((q, i) => {
    const p = `$.questions[${i}]`;
    if (!isObj(q)) {
      add(p, '문항은 객체여야 합니다.');
      return;
    }
    checkKeys(
      q,
      ['id', 'role', 'prompt', 'answerPrincipleId', 'optionPrincipleIds', 'attributeId', 'sourceRef', 'explanation', 'reviewStatus'],
      p,
      add
    );
    checkStr(q, 'id', p, add);
    if (typeof q.id === 'string') {
      if (seenIds.has(q.id)) add(`${p}.id`, `문항 ID가 중복됩니다: ${q.id}`);
      seenIds.add(q.id);
    }
    if (!ROLES.includes(q.role)) add(`${p}.role`, `role은 ${ROLES.join('|')} 중 하나여야 합니다.`);
    checkStr(q, 'prompt', p, add);
    checkStr(q, 'explanation', p, add);
    if (isNonEmptyStr(q.prompt)) {
      const key = q.prompt.trim();
      if (seenPrompts.has(key)) add(`${p}.prompt`, `문항 내용이 ${seenPrompts.get(key)}와 중복됩니다.`);
      else seenPrompts.set(key, q.id);
    }
    if (!principleIds.has(q.answerPrincipleId)) add(`${p}.answerPrincipleId`, `알 수 없는 원칙입니다: ${String(q.answerPrincipleId)}`);
    const opts = q.optionPrincipleIds;
    if (!Array.isArray(opts)) add(`${p}.optionPrincipleIds`, 'optionPrincipleIds 배열이 필요합니다.');
    else {
      if (opts.length !== 3) add(`${p}.optionPrincipleIds`, `보기는 정확히 3개여야 합니다(현재 ${opts.length}개).`);
      if (new Set(opts).size !== opts.length) add(`${p}.optionPrincipleIds`, '보기 원칙이 중복됩니다.');
      if (!opts.includes(q.answerPrincipleId)) add(`${p}.optionPrincipleIds`, '보기에 정답 원칙이 없습니다.');
      opts.forEach((o, k) => {
        if (!principleIds.has(o)) add(`${p}.optionPrincipleIds[${k}]`, `알 수 없는 원칙입니다: ${String(o)}`);
      });
    }
    if (q.attributeId !== null) add(`${p}.attributeId`, 'attributeId는 null이어야 합니다(원문에 속성 매핑 없음).');
    if (!isObj(q.sourceRef)) add(`${p}.sourceRef`, 'sourceRef 객체가 필요합니다.');
    else {
      checkKeys(q.sourceRef, ['role', 'principleId', 'excerptCue'], `${p}.sourceRef`, add);
      if (q.sourceRef.role !== q.role) add(`${p}.sourceRef.role`, 'sourceRef.role이 문항 role과 다릅니다.');
      if (q.sourceRef.principleId !== q.answerPrincipleId) add(`${p}.sourceRef.principleId`, 'sourceRef.principleId가 정답 원칙과 다릅니다.');
      checkStr(q.sourceRef, 'excerptCue', `${p}.sourceRef`, add);
    }
    if (q.reviewStatus !== undefined && !REVIEW_STATUSES.includes(q.reviewStatus)) {
      add(`${p}.reviewStatus`, `reviewStatus는 ${REVIEW_STATUSES.join('|')} 중 하나여야 합니다.`);
    }
  });
  return { ok: issues.length === 0, issues };
}

// ---------- 디렉터리 선택과 로드 ----------
export function resolveContentDir(dir) {
  if (dir) return path.resolve(REPO_ROOT, dir);
  if (process.env.CONTENT_DIR) return path.resolve(REPO_ROOT, process.env.CONTENT_DIR);
  const priv = path.join(REPO_ROOT, 'content', 'private');
  if (existsSync(path.join(priv, FRAMEWORK_FILE))) return priv;
  return path.join(REPO_ROOT, 'content', 'synthetic');
}

function readJson(file, label) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new ContentError(`${label} 파일을 읽을 수 없습니다.`, [{ path: file, message: '파일이 없거나 읽을 수 없습니다.' }]);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new ContentError(`${label} JSON 형식 오류입니다.`, [{ path: file, message: `JSON 파싱 실패: ${e.message}` }]);
  }
}

const STATUS_RANK = { draft: 0, review: 1, approved: 2, published: 3 };

function effectiveVersion(obj, prefix) {
  const cv = obj.contentVersion;
  if (cv) return { id: cv.id, status: cv.status, synthetic: cv.synthetic === true, legacy: false };
  // 기존 planning-docs 형식: contentVersion 없음 → review, synthetic=false
  const hash = createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 8);
  return { id: `${prefix}-legacy-${hash}`, status: 'review', synthetic: false, legacy: true };
}

export function contentLabel({ status, synthetic }) {
  if (synthetic) return LABEL_SYNTHETIC;
  if (status === 'approved' || status === 'published') return '';
  return LABEL_REVIEW;
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function normalizeFramework(fw) {
  return {
    ...fw,
    principles: fw.principles.map((p) => ({
      ...p,
      shortTitle: isNonEmptyStr(p.shortTitle) ? p.shortTitle : null,
      attributes: p.attributes.map((a) => ({ ...a, summary: isNonEmptyStr(a.summary) ? a.summary : null })),
    })),
  };
}

function normalizeRoleQuestions(rq) {
  return { ...rq, questions: rq.questions.map((q) => ({ ...q, reviewStatus: q.reviewStatus ?? 'review' })) };
}

/**
 * 순수 객체로부터 ContentBundle을 만든다(테스트·도구용). 파일 I/O 없음.
 */
export function buildBundle(frameworkObj, roleObj, { releaseProfile = 'preview', dir = null } = {}) {
  const fwRes = validateFramework(frameworkObj);
  const rqRes = validateRoleQuestions(roleObj, frameworkObj);
  const issues = [
    ...fwRes.issues.map((x) => ({ ...x, path: `framework:${x.path}` })),
    ...rqRes.issues.map((x) => ({ ...x, path: `role_questions:${x.path}` })),
  ];
  if (issues.length) throw new ContentError(`콘텐츠 검증 실패(${issues.length}건)`, issues);

  const fwV = effectiveVersion(frameworkObj, 'fw');
  const rqV = effectiveVersion(roleObj, 'role');
  const status = STATUS_RANK[fwV.status] <= STATUS_RANK[rqV.status] ? fwV.status : rqV.status;
  const synthetic = fwV.synthetic || rqV.synthetic;

  if (releaseProfile === 'production') {
    const prodIssues = [];
    if (synthetic) prodIssues.push({ path: 'contentVersion.synthetic', message: 'production에서는 합성 데이터를 사용할 수 없습니다.' });
    for (const [name, v] of [['framework', fwV], ['role_questions', rqV]]) {
      if (v.status !== 'approved' && v.status !== 'published') {
        prodIssues.push({ path: `${name}:contentVersion.status`, message: `production에는 승인(approved/published) 콘텐츠가 필요합니다(현재 ${v.status}${v.legacy ? ', 버전 정보 없음' : ''}).` });
      }
    }
    roleObj.questions.forEach((q, i) => {
      if ((q.reviewStatus ?? 'review') !== 'approved') {
        prodIssues.push({ path: `role_questions:$.questions[${i}].reviewStatus`, message: `production에는 승인된 문항만 사용할 수 있습니다(${q.id}).` });
      }
    });
    if (prodIssues.length) throw new ContentError('production 프로필에서 사용할 수 없는 콘텐츠입니다.', prodIssues);
  }

  const framework = deepFreeze(normalizeFramework(frameworkObj));
  const roleQuestions = deepFreeze(normalizeRoleQuestions(roleObj));
  const principleById = new Map();
  const attributeById = new Map();
  for (const p of framework.principles) {
    principleById.set(p.id, p);
    for (const a of p.attributes) attributeById.set(a.id, Object.freeze({ ...a, principleId: p.id }));
  }
  return {
    version: `${fwV.id}+${rqV.id}`,
    status,
    synthetic,
    label: contentLabel({ status, synthetic }),
    releaseProfile,
    dir,
    contentVersions: { framework: fwV, roleQuestions: rqV },
    framework,
    roleQuestions,
    principleById,
    attributeById,
  };
}

/**
 * loadContent({ dir, releaseProfile }) -> ContentBundle. 실패 시 ContentError(issues[]).
 */
export function loadContent({ dir, releaseProfile = process.env.RELEASE_PROFILE || 'preview' } = {}) {
  const resolved = resolveContentDir(dir);
  const fw = readJson(path.join(resolved, FRAMEWORK_FILE), FRAMEWORK_FILE);
  const rq = readJson(path.join(resolved, ROLE_FILE), ROLE_FILE);
  return buildBundle(fw, rq, { releaseProfile, dir: resolved });
}
