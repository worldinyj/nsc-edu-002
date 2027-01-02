// SAFETY BLITZ 60 — 환경변수 → 설정 객체 (TRD §7)
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const MIN_TEACHER_KEY_LENGTH = 24;

export class ConfigError extends Error {
  constructor(problems) {
    super('설정 오류: ' + problems.join(' / '));
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** 실제 시계: now()와 타이머. 테스트는 같은 모양의 수동 시계를 주입한다. */
export const systemClock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, Math.max(0, ms));
    if (typeof t.unref === 'function') t.unref();
    return t;
  },
  clearTimeout: (t) => clearTimeout(t),
});

function readPackageVersion() {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function intEnv(env, name, def, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError([`${name} 값이 올바르지 않습니다(${min}..${max} 정수)`]);
  }
  return n;
}

/**
 * 환경변수에서 설정을 만든다. production에서 필수값이 없으면 ConfigError.
 * 콘텐츠 승인 여부 검사는 loader(releaseProfile)에서 수행한다.
 */
export function loadConfig(env = process.env) {
  const releaseProfile = env.RELEASE_PROFILE === 'production' ? 'production' : 'preview';
  if (env.RELEASE_PROFILE && !['production', 'preview'].includes(env.RELEASE_PROFILE)) {
    throw new ConfigError(['RELEASE_PROFILE은 preview 또는 production이어야 합니다']);
  }
  const teacherKey = env.TEACHER_KEY || null;
  const contentAdminKey = env.CONTENT_ADMIN_KEY || null;
  const tokenSecretProvided = Boolean(env.TOKEN_SECRET);
  const storageMode = env.STORAGE_MODE || 'memory';
  const problems = [];
  if (!['memory', 'file'].includes(storageMode)) problems.push('STORAGE_MODE는 memory 또는 file이어야 합니다');
  if (releaseProfile === 'production') {
    if (!teacherKey || teacherKey.length < MIN_TEACHER_KEY_LENGTH) {
      problems.push(`production에서는 TEACHER_KEY(${MIN_TEACHER_KEY_LENGTH}자 이상)가 필요합니다`);
    }
    if (!tokenSecretProvided || env.TOKEN_SECRET.length < 32) problems.push('production에서는 TOKEN_SECRET(32자 이상)이 필요합니다');
    if (!env.PUBLIC_ORIGIN) problems.push('production에서는 PUBLIC_ORIGIN이 필요합니다');
    if (contentAdminKey && contentAdminKey === teacherKey) problems.push('CONTENT_ADMIN_KEY는 TEACHER_KEY와 달라야 합니다');
  }
  let publicOrigin = null;
  if (env.PUBLIC_ORIGIN) {
    try {
      const u = new URL(env.PUBLIC_ORIGIN);
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('protocol');
      publicOrigin = u.origin;
    } catch {
      problems.push('PUBLIC_ORIGIN은 http(s) 출처여야 합니다');
    }
  }
  if (problems.length) throw new ConfigError(problems);

  return {
    port: intEnv(env, 'PORT', 3000, 0, 65535),
    host: env.HOST || '0.0.0.0',
    releaseProfile,
    teacherKey,
    contentAdminKey,
    ...tokenSecretOf(env, tokenSecretProvided, storageMode),
    publicOrigin,
    contentDir: env.CONTENT_DIR || null,
    storageMode,
    dataFile: path.resolve(env.DATA_FILE || path.join(ROOT, 'data', 'state.json')),
    frameAncestors: env.FRAME_ANCESTORS || "'self'",
    minGroupSize: intEnv(env, 'MIN_GROUP_SIZE', 5, 1, 1000),
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    logFormat: env.LOG_FORMAT === 'json' || (env.LOG_FORMAT !== 'text' && releaseProfile === 'production') ? 'json' : 'text',
    rateLimits: {
      joinPerMin: intEnv(env, 'RATE_LIMIT_JOIN_PER_MIN', 200, 1, 1_000_000),
      loginPerMin: intEnv(env, 'RATE_LIMIT_LOGIN_PER_MIN', 10, 1, 1_000_000),
      answerPerSec: intEnv(env, 'RATE_LIMIT_ANSWER_PER_SEC', 10, 1, 1_000_000),
    },
    publicDir: path.join(ROOT, 'public'),
    appVersion: readPackageVersion(),
    longPollMs: 25_000,
    liveCoalesceMs: 500,
    sessionTtlMs: 12 * 60 * 60 * 1000,
    tokenTtlMs: 12 * 60 * 60 * 1000,
    clock: systemClock,
  };
}

/**
 * 토큰 서명 키. TOKEN_SECRET이 있으면 그것을 쓰고, 없으면 file 저장소일 때 데이터 파일 옆에
 * 무작위 키를 한 번 만들어(0600) 재시작해도 같은 키를 쓴다(세션은 복구되는데 토큰만 무효가 되는 일 방지).
 * memory 저장소는 재시작하면 세션도 사라지므로 매번 새 키.
 */
function tokenSecretOf(env, provided, storageMode) {
  if (provided) return { tokenSecret: env.TOKEN_SECRET, tokenSecretProvided: true, tokenSecretSource: 'env' };
  if (storageMode === 'file') {
    const file = path.resolve(env.DATA_FILE || path.join(ROOT, 'data', 'state.json')) + '.token-secret';
    try {
      const v = readFileSync(file, 'utf8').trim();
      if (v.length >= 32) return { tokenSecret: v, tokenSecretProvided: false, tokenSecretSource: 'file' };
    } catch {
      /* 없으면 새로 만든다 */
    }
    const v = randomBytes(32).toString('base64url');
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, v + '\n', { mode: 0o600, flag: 'wx' });
      return { tokenSecret: v, tokenSecretProvided: false, tokenSecretSource: 'file' };
    } catch {
      // 동시에 다른 프로세스가 만들었거나 쓸 수 없으면 한 번 더 읽고, 그래도 안 되면 임시 키
      try {
        const again = readFileSync(file, 'utf8').trim();
        if (again.length >= 32) return { tokenSecret: again, tokenSecretProvided: false, tokenSecretSource: 'file' };
      } catch {}
    }
  }
  return { tokenSecret: randomBytes(32).toString('base64url'), tokenSecretProvided: false, tokenSecretSource: 'ephemeral' };
}

/** 테스트·스크립트용: 기본값 위에 덮어쓰기. */
export function makeConfig(overrides = {}, env = {}) {
  const base = loadConfig(env);
  const merged = { ...base, ...overrides };
  merged.rateLimits = { ...base.rateLimits, ...(overrides.rateLimits || {}) };
  return merged;
}
