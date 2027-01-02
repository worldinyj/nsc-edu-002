// SAFETY BLITZ 60 HTTP 앱 (TRD §5, §6). createApp(config) → { server, close, store, manager, bundle, config }
// server는 listen 전 상태로 반환한다(테스트는 port 0으로 listen).
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { loadContent } from './content/loader.js';
import * as deckModule from './engine/deck.js';
import { createSessionManager, EngineError, JOIN_CODE_RE } from './engine/session.js';
import { createStore } from './store/index.js';
import { createTokenService, bearerToken, constantTimeEqual } from './auth.js';
import { createAppRateLimiter } from './ratelimit.js';
import { qrSvg } from './qr.js';
import { buildReviewReport } from './content/review.js';
import { MIN_TEACHER_KEY_LENGTH, systemClock } from './config.js';
import {
  HttpError,
  securityHeaders,
  sendJson,
  sendError,
  sendText,
  readJson,
  serveStatic,
  clientIp,
  requestOrigin,
} from './http-util.js';

const SID = '([A-Za-z0-9_-]{1,64})';
const safeDecode = (v) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return '';
  }
};

export function createApp(config) {
  const clock = config.clock || systemClock;
  const logger = config.logger || { info: () => {}, error: (...a) => console.error(...a) };
  const bundle = config.content || loadContent({ dir: config.contentDir || undefined, releaseProfile: config.releaseProfile });
  const deckApi = config.deckApi || deckModule;
  const store = config.store || createStore(config);
  const tokens = createTokenService({ secret: config.tokenSecret, clock, ttlMs: config.tokenTtlMs ?? 12 * 3600_000, teacherKey: config.teacherKey, adminKey: config.contentAdminKey });
  const limiter = createAppRateLimiter(clock, config.rateLimits);
  const manager = createSessionManager({ store, bundle, deckApi, clock, config, tokens, logger });
  manager.restore();
  const headers = securityHeaders(config.frameAncestors || "'self'");
  const teacherLoginReady = typeof config.teacherKey === 'string' && config.teacherKey.length >= MIN_TEACHER_KEY_LENGTH;
  // 콘텐츠 관리자(SB-05): CONTENT_ADMIN_KEY가 있고 강사 키와 다를 때만 켠다.
  const adminLoginReady =
    typeof config.contentAdminKey === 'string' && config.contentAdminKey.length >= MIN_TEACHER_KEY_LENGTH && config.contentAdminKey !== config.teacherKey;
  let reviewCache = null;

  // ---------- 인증 ----------
  function auth(req, url, { allowQueryToken = false } = {}) {
    let tok = bearerToken(req);
    if (!tok && allowQueryToken) tok = url.searchParams.get('t');
    if (!tok) throw new HttpError(401, 'UNAUTHORIZED', '인증이 필요합니다.');
    const claims = tokens.verify(tok, (sid) => manager.epochOf(sid));
    if (!claims) throw new HttpError(401, 'UNAUTHORIZED', '인증이 만료되었거나 올바르지 않습니다.');
    return claims;
  }
  function requireTeacher(req, url) {
    const c = auth(req, url);
    if (c.role !== 'teacher') throw new HttpError(403, 'FORBIDDEN', '강사 권한이 필요합니다.');
    return c;
  }
  function requirePlayer(req, url) {
    const c = auth(req, url);
    if (c.role !== 'player') throw new HttpError(403, 'FORBIDDEN', '참가자 권한이 필요합니다.');
    const s = manager.get(c.sessionId);
    if (!s) throw new HttpError(401, 'UNAUTHORIZED', '세션을 찾을 수 없습니다.');
    if (!s.players[c.subjectId]) throw new HttpError(401, 'UNAUTHORIZED', '참가 정보를 찾을 수 없습니다.');
    return { claims: c, session: s, playerId: c.subjectId };
  }
  function requireProjector(req, url) {
    const c = auth(req, url);
    if (c.role !== 'projector') throw new HttpError(403, 'FORBIDDEN', '프로젝터 권한이 필요합니다.');
    const s = manager.get(c.sessionId);
    if (!s) throw new HttpError(401, 'UNAUTHORIZED', '세션을 찾을 수 없습니다.');
    return { claims: c, session: s };
  }
  function teacherSession(req, url, sid) {
    requireTeacher(req, url);
    return manager.must(sid);
  }

  function rate(name, key) {
    const r = limiter.take(name, key);
    if (!r.ok) throw new HttpError(429, 'RATE_LIMITED', '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.', { 'Retry-After': String(r.retryAfterSec) });
  }

  function longPollParams(url) {
    const wait = url.searchParams.get('wait') === '1';
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw !== null && /^\d{1,12}$/.test(sinceRaw) ? Number(sinceRaw) : null;
    return { wait: wait && since !== null, since };
  }

  async function maybeWait(req, res, url, sessionId) {
    const { wait, since } = longPollParams(url);
    if (!wait) return;
    await manager.waitForChange(sessionId, since, config.longPollMs ?? 25_000, (finish) => res.on('close', finish));
  }

  // ---------- 라우트 ----------
  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern + '$'), handler });

  // Cloud Run(구글 프런트엔드)은 /healthz처럼 z로 끝나는 경로를 가로채 404를 돌려준다. 브라우저는 /api/health를 쓴다.
  const healthHandler = async (ctx) => {
    sendJson(ctx.res, 200, {
      ok: true,
      version: config.appVersion,
      contentVersion: bundle.version,
      contentLabel: bundle.label,
      storage: store.kind,
      releaseProfile: config.releaseProfile,
      teacherLogin: teacherLoginReady,
      contentAdmin: adminLoginReady,
    });
  };
  route('GET', '/healthz', healthHandler);
  route('GET', '/api/health', healthHandler);

  route('POST', '/api/teacher/login', async (ctx) => {
    rate('login', ctx.ip);
    const body = await readJson(ctx.req);
    if (!teacherLoginReady) {
      throw new HttpError(503, 'TEACHER_LOGIN_DISABLED', `강사 로그인을 사용할 수 없습니다. 서버에 TEACHER_KEY(${MIN_TEACHER_KEY_LENGTH}자 이상)를 설정하세요.`);
    }
    if (typeof body.key !== 'string' || body.key.length > 512 || !constantTimeEqual(body.key, config.teacherKey)) {
      throw new HttpError(401, 'BAD_TEACHER_KEY', '강사 키가 올바르지 않습니다.');
    }
    const { token, expiresAt } = tokens.issue({ role: 'teacher', sessionId: 'all', subjectId: 'teacher' });
    sendJson(ctx.res, 200, { teacherToken: token, expiresAt });
  });

  route('POST', '/api/admin/login', async (ctx) => {
    rate('login', ctx.ip);
    const body = await readJson(ctx.req);
    if (!adminLoginReady) {
      throw new HttpError(503, 'CONTENT_ADMIN_DISABLED', `콘텐츠 검토 화면이 꺼져 있습니다. 서버에 강사 키와 다른 CONTENT_ADMIN_KEY(${MIN_TEACHER_KEY_LENGTH}자 이상)를 설정하세요.`);
    }
    if (typeof body.key !== 'string' || body.key.length > 512 || !constantTimeEqual(body.key, config.contentAdminKey)) {
      throw new HttpError(401, 'BAD_ADMIN_KEY', '콘텐츠 관리자 키가 올바르지 않습니다.');
    }
    const { token, expiresAt } = tokens.issue({ role: 'admin', sessionId: 'all', subjectId: 'admin' });
    sendJson(ctx.res, 200, { adminToken: token, expiresAt });
  });

  route('GET', '/api/admin/content', async (ctx) => {
    const c = auth(ctx.req, ctx.url);
    if (c.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', '콘텐츠 관리자 권한이 필요합니다.');
    if (!reviewCache) reviewCache = buildReviewReport(bundle);
    sendJson(ctx.res, 200, reviewCache);
  });

  route('POST', '/api/sessions', async (ctx) => {
    requireTeacher(ctx.req, ctx.url);
    const body = await readJson(ctx.req);
    const s = manager.createSession(body.settings);
    sendJson(ctx.res, 201, manager.teacherView(s, ctx.origin));
  });

  route('GET', `/api/sessions/${SID}`, async (ctx, [sid]) => {
    teacherSession(ctx.req, ctx.url, sid);
    await maybeWait(ctx.req, ctx.res, ctx.url, sid);
    sendJson(ctx.res, 200, manager.teacherView(manager.must(sid), ctx.origin));
  });

  route('PATCH', `/api/sessions/${SID}/settings`, async (ctx, [sid]) => {
    const s = teacherSession(ctx.req, ctx.url, sid);
    const body = await readJson(ctx.req);
    manager.patchSettings(s, body);
    sendJson(ctx.res, 200, manager.teacherView(s, ctx.origin));
  });

  route('POST', `/api/sessions/${SID}/rounds`, async (ctx, [sid]) => {
    const s = teacherSession(ctx.req, ctx.url, sid);
    await readJson(ctx.req);
    manager.createRound(s);
    sendJson(ctx.res, 201, manager.teacherView(s, ctx.origin));
  });

  for (const action of ['start', 'close', 'reveal', 'cancel']) {
    route('POST', `/api/sessions/${SID}/rounds/${SID}/${action}`, async (ctx, [sid, rid]) => {
      const s = teacherSession(ctx.req, ctx.url, sid);
      const body = await readJson(ctx.req);
      if (action === 'start') manager.startRound(s, rid);
      else if (action === 'close') manager.closeRound(s, rid);
      else if (action === 'reveal') manager.revealRound(s, rid);
      else manager.cancelRound(s, rid, body.reason);
      sendJson(ctx.res, 200, manager.teacherView(s, ctx.origin));
    });
  }

  route('POST', `/api/sessions/${SID}/practice`, async (ctx, [sid]) => {
    const s = teacherSession(ctx.req, ctx.url, sid);
    const body = await readJson(ctx.req);
    manager.setPractice(s, body.on);
    sendJson(ctx.res, 200, manager.teacherView(s, ctx.origin));
  });

  route('POST', `/api/sessions/${SID}/end`, async (ctx, [sid]) => {
    const s = teacherSession(ctx.req, ctx.url, sid);
    await readJson(ctx.req);
    manager.endSession(s);
    sendJson(ctx.res, 200, manager.teacherView(s, ctx.origin));
  });

  route('GET', `/api/sessions/${SID}/export\\.csv`, async (ctx, [sid]) => {
    const s = teacherSession(ctx.req, ctx.url, sid);
    sendText(ctx.res, 200, manager.csv(s), 'text/csv; charset=utf-8', {
      'Content-Disposition': `attachment; filename="safety-blitz-${s.joinCode}-aggregate.csv"`,
    });
  });

  route('GET', `/api/sessions/${SID}/qr\\.svg`, async (ctx, [sid]) => {
    const c = auth(ctx.req, ctx.url, { allowQueryToken: true });
    if (c.role === 'player') throw new HttpError(403, 'FORBIDDEN', '권한이 없습니다.');
    if (c.role === 'projector' && c.sessionId !== sid) throw new HttpError(403, 'FORBIDDEN', '다른 세션에는 접근할 수 없습니다.');
    const s = manager.must(sid);
    const svg = await qrSvg(manager.joinUrlOf(s, ctx.origin));
    sendText(ctx.res, 200, svg, 'image/svg+xml; charset=utf-8');
  });

  route('GET', '/api/join/([^/]{1,32})', async (ctx, [code]) => {
    rate('joinCheck', ctx.ip);
    const s = manager.findByJoinCode(safeDecode(code));
    if (!s) throw new HttpError(404, 'JOIN_CODE_INVALID', '참가 코드가 올바르지 않거나 종료된 세션입니다.');
    sendJson(ctx.res, 200, { ok: true, contentLabel: bundle.label });
  });

  route('POST', '/api/join', async (ctx) => {
    rate('join', ctx.ip);
    const body = await readJson(ctx.req);
    if (typeof body.joinCode !== 'string') throw new HttpError(400, 'BAD_REQUEST', '참가 코드를 입력해 주세요.');
    const out = manager.join({ joinCode: body.joinCode, alias: body.alias, showAlias: body.showAlias });
    sendJson(ctx.res, 201, out);
  });

  route('GET', '/api/play/state', async (ctx) => {
    const { session, playerId } = requirePlayer(ctx.req, ctx.url);
    await maybeWait(ctx.req, ctx.res, ctx.url, session.sessionId);
    const s = manager.get(session.sessionId);
    sendJson(ctx.res, 200, manager.playerView(s, playerId));
  });

  route('POST', '/api/play/answer', async (ctx) => {
    const { session, playerId } = requirePlayer(ctx.req, ctx.url);
    rate('answer', playerId);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 200, manager.answer(session, playerId, body));
  });

  route('GET', '/api/play/result', async (ctx) => {
    const { session, playerId } = requirePlayer(ctx.req, ctx.url);
    sendJson(ctx.res, 200, manager.playerResult(session, playerId, ctx.url.searchParams.get('roundId')));
  });

  route('POST', '/api/play/consent', async (ctx) => {
    const { session, playerId } = requirePlayer(ctx.req, ctx.url);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 200, manager.setConsent(session, playerId, body.showAlias));
  });

  route('POST', '/api/play/practice-answer', async (ctx) => {
    const { session, playerId } = requirePlayer(ctx.req, ctx.url);
    rate('answer', playerId);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 200, manager.practiceAnswer(session, playerId, body.optionId));
  });

  route('GET', '/api/projector/state', async (ctx) => {
    const { session } = requireProjector(ctx.req, ctx.url);
    await maybeWait(ctx.req, ctx.res, ctx.url, session.sessionId);
    sendJson(ctx.res, 200, manager.projectorView(manager.get(session.sessionId), ctx.origin));
  });

  route('GET', '/api/practice/deck', async (ctx) => {
    const { session, playerId } = requirePlayer(ctx.req, ctx.url);
    const q = Object.fromEntries(ctx.url.searchParams);
    sendJson(ctx.res, 200, manager.personalPracticeDeck(session, playerId, q));
  });

  route('POST', '/api/practice/check', async (ctx) => {
    const { session, playerId } = requirePlayer(ctx.req, ctx.url);
    rate('answer', playerId);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 200, manager.personalPracticeCheck(session, playerId, body));
  });

  // ---------- 요청 처리 ----------
  async function handle(req, res) {
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    // HTTPS로 들어온 요청에만 HSTS(Cloud Run 등 프록시 뒤는 TRUST_PROXY=1일 때 X-Forwarded-Proto를 믿는다)
    if (req.socket?.encrypted || (config.trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https')) {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    }
    let url;
    try {
      url = new URL(req.url || '/', 'http://local');
    } catch {
      return sendError(res, 400, 'BAD_REQUEST', '잘못된 요청 주소입니다.');
    }
    const pathname = url.pathname;
    const ctx = { req, res, url, ip: clientIp(req, config.trustProxy), origin: requestOrigin(req) };
    try {
      if (pathname === '/healthz' || pathname.startsWith('/api/')) {
        let matchedPath = false;
        for (const r of routes) {
          const m = r.re.exec(pathname);
          if (!m) continue;
          matchedPath = true;
          if (r.method !== req.method) continue;
          return await r.handler(ctx, m.slice(1));
        }
        if (matchedPath) return sendError(res, 405, 'METHOD_NOT_ALLOWED', '허용되지 않은 메서드입니다.');
        return sendError(res, 404, 'NOT_FOUND', '요청한 API가 없습니다.');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '허용되지 않은 메서드입니다.');
      const jm = /^\/j\/([^/]{1,16})\/?$/.exec(pathname);
      if (jm) {
        const code = safeDecode(jm[1]).trim().toUpperCase();
        const target = JOIN_CODE_RE.test(code) ? `/play.html?c=${code}` : '/play.html';
        res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (await serveStatic(req, res, config.publicDir, pathname)) return;
      // 사람이 연 페이지 주소면 안내 화면(404), 그 외(스크립트·이미지 등)는 짧은 글자
      if (String(req.headers.accept || '').includes('text/html') && (await serveStatic(req, res, config.publicDir, '/404.html', { status: 404 }))) return;
      sendText(res, 404, '페이지를 찾을 수 없습니다.', 'text/plain; charset=utf-8');
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof HttpError) return sendError(res, err.status, err.code, err.message, err.headers || {});
      if (err instanceof EngineError) return sendError(res, err.status, err.code, err.message);
      logger.error(`[http] rid=${req.requestId} ${req.method} ${pathname} 처리 오류: ${err && err.stack ? err.stack : err}`);
      return sendJson(res, 500, { error: { code: 'INTERNAL', message: `서버 오류가 발생했습니다. 문의할 때 이 번호를 알려 주세요: ${req.requestId}`, requestId: req.requestId } });
    }
  }

  const server = http.createServer((req, res) => {
    const started = Date.now();
    // 요청 ID: 앞단(프록시)이 준 안전한 값이 있으면 이어 쓰고, 없으면 새로 만든다. 오류 응답·기록에 함께 남겨 문의 시 추적한다.
    const incoming = String(req.headers['x-request-id'] || '');
    const rid = /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : randomBytes(9).toString('base64url');
    req.requestId = rid;
    res.setHeader('X-Request-Id', rid);
    handle(req, res).finally(() => {
      if (config.logRequests) {
        // 토큰·별명·참가 코드가 섞이지 않도록 경로만 기록(쿼리 제외, 세션 ID는 앞 4자만)
        const p = (req.url || '').split('?')[0].replace(/\/j\/[^/]+/, '/j/:code').replace(/\/(s_[A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, '/$1…');
        const ms = Date.now() - started;
        if (config.logFormat === 'json') logger.info(JSON.stringify({ t: new Date().toISOString(), rid, method: req.method, path: p, status: res.statusCode, ms }));
        else logger.info(`${req.method} ${p} ${res.statusCode} ${ms}ms rid=${rid}`);
      }
    });
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 60_000;

  async function close() {
    manager.close();
    await new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    await store.close();
  }

  return { server, close, store, manager, bundle, config, tokens };
}
