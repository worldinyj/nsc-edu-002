// SAFETY BLITZ 60 — shared API client (Track B).
// Contract: docs/TRD.md §5. The client never receives or stores answers.

const DEFAULT_TIMEOUT_MS = 12000;
const LONG_POLL_TIMEOUT_MS = 35000; // server answers within 25 s
const SLOW_MS = 3500;

/** Error with a Korean, user-facing message. */
export class ApiError extends Error {
  constructor(message, { status = 0, code = 'NETWORK', network = false } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.network = network;
  }
  get isAuth() { return this.status === 401 || this.status === 403; }
  get isNotFound() { return this.status === 404; }
}

const STATUS_MESSAGES = {
  400: '요청 내용을 확인해 주세요.',
  401: '인증이 만료되었어요. 다시 로그인하거나 입장해 주세요.',
  403: '이 작업을 할 수 있는 권한이 없어요.',
  404: '찾을 수 없어요. 코드나 주소를 다시 확인해 주세요.',
  409: '지금 상태에서는 할 수 없는 작업이에요. 화면을 새로 고칠게요.',
  413: '보낸 내용이 너무 커요.',
  429: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.',
  500: '서버에 문제가 생겼어요. 잠시 후 다시 시도해 주세요.',
  503: '서버가 잠시 응답하지 않아요. 잠시 후 다시 시도해 주세요.',
};

export const NETWORK_MESSAGE = '서버에 연결할 수 없어요. 와이파이·데이터 연결을 확인해 주세요.';

// ---------- server clock offset ----------
// offset = serverTime - localTime. Best sample = the one with the smallest round trip.
const clock = { offset: 0, bestRtt: Infinity, samples: 0 };

function noteServerTime(serverNow, t0, t1, longPoll) {
  if (typeof serverNow !== 'number' || !Number.isFinite(serverNow)) return;
  const rtt = t1 - t0;
  if (!longPoll) {
    // Keep the lowest-RTT sample, but let fresh samples refresh it slowly (drift).
    if (rtt <= clock.bestRtt * 1.5 || clock.samples === 0) {
      clock.offset = serverNow - (t0 + rtt / 2);
      clock.bestRtt = Math.min(clock.bestRtt, rtt);
    }
  } else if (clock.samples === 0) {
    // A long-poll response is stamped when sent; assume a short one-way trip.
    clock.offset = serverNow - t1 + 50;
  }
  clock.samples += 1;
}

/** Current time on the server's clock (display only; the server decides). */
export function serverNow() { return Date.now() + clock.offset; }
export function clockInfo() { return { ...clock }; }

// ---------- connectivity ----------
const netListeners = new Set();
const net = { online: typeof navigator === 'undefined' ? true : navigator.onLine !== false, slow: false, failing: false };

function emitNet() { for (const fn of netListeners) { try { fn({ ...net }); } catch { /* ignore */ } } }
/** Subscribe to {online, slow, failing}. Returns an unsubscribe function. */
export function onNetworkChange(fn) { netListeners.add(fn); fn({ ...net }); return () => netListeners.delete(fn); }
function setNet(patch) {
  let changed = false;
  for (const [k, v] of Object.entries(patch)) if (net[k] !== v) { net[k] = v; changed = true; }
  if (changed) emitNet();
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => setNet({ online: true }));
  window.addEventListener('offline', () => setNet({ online: false }));
}

// ---------- fetch wrapper ----------
/**
 * request(path, { method, body, token, timeout, signal, longPoll, raw })
 * Returns parsed JSON (or Response when raw). Throws ApiError with Korean message.
 */
export async function request(path, opts = {}) {
  const { method = 'GET', body, token, timeout = DEFAULT_TIMEOUT_MS, signal, longPoll = false, raw = false, accept } = opts;
  const headers = { Accept: accept || 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
  const slowTimer = longPoll ? null : setTimeout(() => setNet({ slow: true }), SLOW_MS);

  const t0 = Date.now();
  let res;
  try {
    res = await fetch(path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal, cache: 'no-store', credentials: 'same-origin',
    });
  } catch (err) {
    clearTimeout(timer); if (slowTimer) clearTimeout(slowTimer);
    if (signal) signal.removeEventListener('abort', onAbort);
    if (signal && signal.aborted && !timedOut) {
      const e = new ApiError('요청을 취소했어요.', { code: 'ABORTED' }); e.aborted = true; throw e;
    }
    setNet({ failing: true });
    throw new ApiError(timedOut ? '응답이 늦어요. 연결 상태를 확인해 주세요.' : NETWORK_MESSAGE,
      { code: timedOut ? 'TIMEOUT' : 'NETWORK', network: true });
  }
  clearTimeout(timer); if (slowTimer) clearTimeout(slowTimer);
  if (signal) signal.removeEventListener('abort', onAbort);
  const t1 = Date.now();
  setNet({ failing: false, slow: !longPoll && t1 - t0 > SLOW_MS, online: true });

  if (raw && res.ok) return res;

  let data = null;
  const ctype = res.headers.get('content-type') || '';
  if (ctype.includes('application/json')) {
    try { data = await res.json(); } catch { data = null; }
  } else if (!res.ok) {
    try { await res.text(); } catch { /* ignore */ }
  } else {
    return res.text();
  }
  if (data && typeof data.serverNow === 'number') noteServerTime(data.serverNow, t0, t1, longPoll);

  if (!res.ok) {
    const code = data && data.error && data.error.code ? data.error.code : `HTTP_${res.status}`;
    const message = (data && data.error && data.error.message) || STATUS_MESSAGES[res.status]
      || (res.status >= 500 ? STATUS_MESSAGES[500] : '요청을 처리하지 못했어요.');
    throw new ApiError(message, { status: res.status, code });
  }
  return data;
}

export const api = {
  get: (path, o = {}) => request(path, { ...o, method: 'GET' }),
  post: (path, body = {}, o = {}) => request(path, { ...o, method: 'POST', body }),
  patch: (path, body = {}, o = {}) => request(path, { ...o, method: 'PATCH', body }),
};

/** Fetch a file with the bearer token; returns a Blob. */
export async function fetchBlob(path, token) {
  const res = await request(path, { token, raw: true, accept: '*/*' });
  return res.blob();
}

// ---------- long-poll ----------
/**
 * Long-poll a state endpoint (`?wait=1&since=<version>`).
 * poller = longPoll({ url:(since)=>string, token:()=>string, onData, onError, onFatal })
 * poller.poke() refetches immediately (no wait). poller.stop() ends it.
 */
export function longPoll({ url, token, onData, onError, onFatal }) {
  let version = null;
  let stopped = false;
  let ctrl = null;
  let backoff = 0;
  let wakeTimer = null;
  let immediate = true; // first request: no wait
  let running = false;

  const sleep = (ms) => new Promise((resolve) => { wakeTimer = setTimeout(resolve, ms); });

  async function loop() {
    if (running) return;
    running = true;
    while (!stopped) {
      const wait = !immediate && version !== null;
      immediate = false;
      ctrl = new AbortController();
      try {
        const q = wait ? `wait=1&since=${encodeURIComponent(version)}` : (version !== null ? `since=${encodeURIComponent(version)}` : '');
        const data = await request(url(q), { token: token(), signal: ctrl.signal, longPoll: wait, timeout: wait ? LONG_POLL_TIMEOUT_MS : DEFAULT_TIMEOUT_MS });
        backoff = 0;
        if (data && data.version !== undefined) version = data.version;
        if (!stopped) onData(data);
      } catch (err) {
        if (stopped) break;
        if (err.aborted) continue; // poke(): go again at once
        if (err.isAuth || err.isNotFound) { stopped = true; if (onFatal) onFatal(err); break; }
        if (onError) onError(err);
        backoff = Math.min(backoff ? backoff * 2 : 1000, 15000);
        await sleep(backoff + Math.floor(Math.random() * 400));
      }
    }
    running = false;
  }

  loop();
  return {
    poke() { immediate = true; if (wakeTimer) clearTimeout(wakeTimer); if (ctrl) ctrl.abort(); if (!running && !stopped) loop(); },
    stop() { stopped = true; if (wakeTimer) clearTimeout(wakeTimer); if (ctrl) ctrl.abort(); },
    get version() { return version; },
  };
}

/** crypto.randomUUID with a fallback for older in-app browsers. */
export function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** GET /api/health (no auth). /healthz is intercepted by Cloud Run's frontend, so browsers use /api/health. Resolves null on failure. */
export async function health() {
  try { return await api.get('/api/health', { timeout: 6000 }); } catch { return null; }
}
