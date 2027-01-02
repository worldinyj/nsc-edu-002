// HTTP 공통 도우미: 보안 헤더, JSON 응답·오류, 본문 읽기(8KB 제한), 정적 파일.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

export const BODY_LIMIT = 8 * 1024;

export class HttpError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json; charset=utf-8',
};

export function securityHeaders(frameAncestors) {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

export function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
    ...headers,
  });
  res.end(data);
}

export function sendError(res, status, code, message, headers = {}) {
  sendJson(res, status, { error: { code, message } }, headers);
}

export function sendText(res, status, text, contentType, headers = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

/** JSON 본문 읽기. 없으면 {}. 8KB 초과 413, 형식 오류 400. */
export function readJson(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > limit) {
      req.resume();
      return reject(new HttpError(413, 'BODY_TOO_LARGE', '요청 본문이 너무 큽니다(최대 8KB).', { Connection: 'close' }));
    }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (c) => {
      if (failed) return;
      size += c.length;
      if (size > limit) {
        failed = true;
        reject(new HttpError(413, 'BODY_TOO_LARGE', '요청 본문이 너무 큽니다(최대 8KB).', { Connection: 'close' }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (failed) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const v = JSON.parse(raw);
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object');
        resolve(v);
      } catch {
        reject(new HttpError(400, 'BAD_JSON', '요청 본문이 올바른 JSON 객체가 아닙니다.'));
      }
    });
    req.on('error', (e) => {
      if (!failed) reject(new HttpError(400, 'BAD_REQUEST', '요청을 읽지 못했습니다.'));
    });
  });
}

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.webmanifest', '.map']);
const STATIC_CACHE = new Map(); // file -> { key, etag, raw, gz, br }
const STATIC_CACHE_MAX_BYTES = 512 * 1024; // 이보다 큰 파일은 캐시·압축 없이 그대로 보낸다

/** 파일 내용(크기·수정 시각 기준)을 읽어 ETag와 gzip·brotli 판을 메모리에 둔다. 작은 정적 파일 전용. */
async function loadStatic(file, st, ext) {
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = STATIC_CACHE.get(file);
  if (hit && hit.key === key) return hit;
  const raw = await fs.promises.readFile(file);
  const etag = `"${createHash('sha256').update(raw).digest('base64url').slice(0, 22)}"`;
  const entry = { key, etag, raw, gz: null, br: null };
  if (COMPRESSIBLE.has(ext) && raw.length >= 512) {
    entry.gz = zlib.gzipSync(raw, { level: 9 });
    entry.br = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
  }
  STATIC_CACHE.set(file, entry);
  return entry;
}

function pickEncoding(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  const q = (name) => {
    const m = new RegExp(`(?:^|,)\\s*${name}\\s*(?:;\\s*q=([0-9.]+))?`, 'i').exec(ae);
    return m ? (m[1] === undefined ? 1 : Number(m[1])) : 0;
  };
  if (q('br') > 0) return 'br';
  if (q('gzip') > 0) return 'gzip';
  return null;
}

/** public/ 아래 파일 제공. 점 파일·상위 경로 차단. ETag 재검증(304), gzip·brotli 압축. 처리했으면 true. */
export async function serveStatic(req, res, publicDir, pathname, { status = 200 } = {}) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (rel.includes('\0')) return false;
  if (rel === '/' || rel === '') rel = '/index.html';
  const parts = rel.split('/').filter(Boolean);
  if (parts.some((p) => p.startsWith('.') || p === '..')) return false;
  const root = path.resolve(publicDir);
  const file = path.resolve(root, ...parts);
  if (file !== root && !file.startsWith(root + path.sep)) return false;
  let st;
  try {
    st = await fs.promises.stat(file);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  const type = CONTENT_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    // 새 판을 올린 직후에도 옛 JS·CSS가 섞이지 않도록 모든 정적 파일은 매번 재검증한다(ETag로 304, 비용이 적음).
    'Cache-Control': ext === '.svg' || ext === '.ico' ? 'public, max-age=300' : 'no-cache',
    'Last-Modified': st.mtime.toUTCString(),
  };
  if (st.size > STATIC_CACHE_MAX_BYTES) {
    res.writeHead(status, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end(), true;
    await new Promise((resolve) => {
      const s = fs.createReadStream(file);
      s.on('error', () => {
        res.destroy();
        resolve();
      });
      s.on('end', resolve);
      s.pipe(res);
    });
    return true;
  }
  const entry = await loadStatic(file, st, ext);
  headers.ETag = entry.etag;
  if (entry.gz) headers.Vary = 'Accept-Encoding';
  const inm = String(req.headers['if-none-match'] || '');
  if (status === 200 && inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === entry.etag)) {
    res.writeHead(304, { ETag: entry.etag, 'Cache-Control': headers['Cache-Control'], ...(headers.Vary ? { Vary: headers.Vary } : {}) });
    res.end();
    return true;
  }
  let body = entry.raw;
  if (entry.gz) {
    const enc = pickEncoding(req);
    if (enc === 'br') (body = entry.br), (headers['Content-Encoding'] = 'br');
    else if (enc === 'gzip') (body = entry.gz), (headers['Content-Encoding'] = 'gzip');
  }
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end(), true;
  res.end(body);
  return true;
}

export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim().slice(0, 64);
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function requestOrigin(req) {
  const xfp = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = xfp === 'https' || xfp === 'http' ? xfp : req.socket?.encrypted ? 'https' : 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const safeHost = /^[A-Za-z0-9.\-:\[\]]{1,255}$/.test(host) ? host : 'localhost';
  return `${proto}://${safeHost}`;
}
