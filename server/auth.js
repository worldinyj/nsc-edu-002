// HMAC 토큰 (TRD §6.5): role.sessionId.subjectId.exp.sig
// sig = HMAC-SHA256(TOKEN_SECRET, "role.sessionId.subjectId.exp.epoch")
// epoch는 토큰에 싣지 않고 검증 시 세션에서 읽는다 → 세션 종료(epoch 증가) 시 기존 토큰 전부 무효.
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

export const ROLES = Object.freeze(['teacher', 'projector', 'player', 'admin']);
const PART_RE = /^[A-Za-z0-9_-]{1,64}$/;

function sign(secret, payload) {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function safeEqualStr(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** 길이와 무관하게 상수 시간 비교(양쪽 SHA-256 다이제스트 비교). */
export function constantTimeEqual(a, b) {
  const da = createHash('sha256').update(String(a ?? '')).digest();
  const db = createHash('sha256').update(String(b ?? '')).digest();
  return timingSafeEqual(da, db);
}

export function createTokenService({ secret, clock, ttlMs, teacherKey, adminKey }) {
  // 강사 토큰의 epoch: TEACHER_KEY가 바뀌면 기존 강사 토큰 무효.
  const teacherEpoch = teacherKey ? createHash('sha256').update('tk:' + teacherKey).digest('base64url').slice(0, 16) : 'none';
  // 콘텐츠 관리자 토큰의 epoch: CONTENT_ADMIN_KEY가 바뀌면 기존 관리자 토큰 무효.
  const adminEpoch = adminKey ? createHash('sha256').update('ak:' + adminKey).digest('base64url').slice(0, 16) : 'none';
  const fixedEpoch = (role) => (role === 'teacher' ? teacherEpoch : role === 'admin' ? adminEpoch : null);

  /** exp를 주면 그 시각(세션 만료 등)으로 고정 → 같은 입력이면 같은 토큰. */
  function issue({ role, sessionId, subjectId, epoch, exp: fixedExp }) {
    if (!ROLES.includes(role)) throw new Error('bad role');
    if (!PART_RE.test(sessionId) || !PART_RE.test(subjectId)) throw new Error('bad token part');
    const exp = Math.floor(fixedExp ?? clock.now() + ttlMs);
    const ep = fixedEpoch(role) ?? String(epoch ?? 0);
    const sig = sign(secret, `${role}.${sessionId}.${subjectId}.${exp}.${ep}`);
    return { token: `${role}.${sessionId}.${subjectId}.${exp}.${sig}`, expiresAt: exp };
  }

  /** 구조·만료만 확인한 뒤 epoch 조회 함수로 서명을 검증한다. 실패 시 null. */
  function verify(token, epochOf) {
    if (typeof token !== 'string' || token.length > 400) return null;
    const parts = token.split('.');
    if (parts.length !== 5) return null;
    const [role, sessionId, subjectId, expStr, sig] = parts;
    if (!ROLES.includes(role) || !PART_RE.test(sessionId) || !PART_RE.test(subjectId)) return null;
    if (!/^\d{1,16}$/.test(expStr)) return null;
    const exp = Number(expStr);
    if (exp <= clock.now()) return null;
    let ep;
    if (fixedEpoch(role)) ep = fixedEpoch(role);
    else {
      const e = epochOf(sessionId);
      if (e === null || e === undefined) return null;
      ep = String(e);
    }
    const expected = sign(secret, `${role}.${sessionId}.${subjectId}.${exp}.${ep}`);
    if (!safeEqualStr(sig, expected)) return null;
    return { role, sessionId, subjectId, exp };
  }

  return { issue, verify, teacherEpoch };
}

export function bearerToken(req) {
  const h = req.headers['authorization'];
  if (typeof h !== 'string') return null;
  const m = /^Bearer\s+(\S+)$/i.exec(h.trim());
  return m ? m[1] : null;
}
