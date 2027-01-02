// SAFETY BLITZ 60 — shared UI helpers (Track B). No answers, no content text here.
import { onNetworkChange, request } from './api.js';

/** Tiny element builder. attrs: class, text, dataset via data-*, aria-*, on:{event:fn}. Never sets inline style. */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'style') throw new Error('inline style is not allowed (CSP)');
    else if (k in el && typeof v !== 'string' && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Replace all children of el. */
export function render(el, ...children) { el.replaceChildren(); append(el, children); return el; }

/** Show exactly one [data-screen] inside root; moves focus to its heading for screen readers. */
export function showScreen(name, root = document, { focus = true } = {}) {
  let shown = null;
  for (const s of $$('[data-screen]', root)) {
    const on = s.dataset.screen === name;
    s.hidden = !on;
    if (on) shown = s;
  }
  if (shown && focus) {
    const target = shown.querySelector('[data-focus]') || shown.querySelector('h1, h2');
    if (target) { if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1'); target.focus({ preventScroll: false }); }
  }
  return shown;
}

/** Announce politely to screen readers via the page's live region. */
export function announce(text) {
  const live = document.getElementById('sr-live');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { live.textContent = text; }, 30);
}

// ---------- game metadata (UI copy only; no answers) ----------
export const MODES = {
  principle_match: {
    no: 'GAME 01', title: '원칙 스피드 매치', en: 'PRINCIPLE MATCH',
    purpose: '속성 이름을 보고, 그 속성이 속한 원칙을 고릅니다.',
    how: '속성 이름이 나오면 세 원칙 중 하나를 누르세요.',
    expected: '60초 플레이 + 해설 30~60초',
  },
  attribute_rush: {
    no: 'GAME 02', title: '40속성 키워드 러시', en: 'ATTRIBUTE RUSH',
    purpose: '정의 문장을 읽고, 알맞은 속성 이름과 코드를 고릅니다.',
    how: '정의를 읽고 세 속성 중 하나를 누르세요.',
    expected: '60초 플레이 + 해설 30~60초',
  },
  role_decoder: {
    no: 'GAME 03', title: '직급 행동 디코더', en: 'ROLE DECODER',
    purpose: '직급 배지와 행동 요약을 보고, 자료에 수록된 원칙을 고릅니다.',
    how: '직급과 행동을 읽고 세 원칙 중 하나를 누르세요.',
    expected: '60초 플레이 + 해설 30~60초',
  },
};
export const modeTitle = (m) => (MODES[m] ? MODES[m].title : '게임');

export const ROLE_LABELS = { senior: '고급관리자', middle: '중간관리자', junior: '초급관리자', employee: '종사자' };
/** Principle codes are structural (TRD §3.1). Names come from the server only. */
export const PRINCIPLE_CODES = ['PA', 'QA', 'CO', 'LA', 'DM', 'WE', 'CL', 'PI', 'RC', 'WP'];

export const ROUND_STATE_LABELS = {
  DRAFT: '준비 중', LOBBY: '대기실', COUNTDOWN: '카운트다운', PLAYING: '진행 중',
  LOCKED: '마감 · 집계 중', RESULTS: '결과 공개', CANCELLED: '취소됨',
};

export const LEARNING_NOTE = '점수는 기억 게임의 결과일 뿐이에요. 안전문화 수준이나 업무·인사 평가와 관계없어요. 실제 업무에서는 서두르지 말고 충분히 검토하세요.';

// ---------- formatting ----------
export function fmtSeconds(ms) { return Math.max(0, Math.ceil(ms / 1000)); }
export function fmtClock(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}:${String(s % 60).padStart(2, '0')}` : String(s);
}
export function pct(n) { return n === null || n === undefined || Number.isNaN(n) ? '—' : `${Math.round(n * 100)}%`; }
/** Join code shown in big letters: "ABC DEF". */
export function spacedCode(code) { return code ? `${code.slice(0, 3)} ${code.slice(3)}` : ''; }
/** Normalise typed codes: uppercase, drop spaces and hyphens. */
export function normalizeCode(v) { return String(v || '').toUpperCase().replace(/[\s-]/g, ''); }
export const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/; // no 0 O 1 I

/** Set a CSS custom property through CSSOM (allowed by CSP, unlike style="" attributes). */
export function setVar(el, name, value) { el.style.setProperty(name, value); return el; }

// ---------- banners ----------
/** Demo/review banner from contentLabel / demoLabel. */
export function setDemoBanner(label) {
  const el = document.getElementById('demo-banner');
  if (!el) return;
  if (label && String(label).trim()) {
    el.textContent = `시연·검토용 화면 · ${label}`;
    el.hidden = false;
  } else { el.hidden = true; el.textContent = ''; }
}

/** Wires the #net-banner to connectivity; retry button calls onRetry. */
export function wireNetworkBanner(onRetry) {
  const el = document.getElementById('net-banner');
  if (!el) return () => {};
  const msg = el.querySelector('[data-net-msg]');
  const btn = el.querySelector('button');
  if (btn && onRetry) btn.addEventListener('click', () => onRetry());
  return onNetworkChange((s) => {
    let text = '';
    if (!s.online) text = '인터넷 연결이 끊겼어요. 연결되면 자동으로 이어서 할게요.';
    else if (s.failing) text = '서버와 연결이 불안정해요. 자동으로 다시 시도하는 중이에요.';
    else if (s.slow) text = '네트워크가 느려요. 잠시만 기다려 주세요.';
    el.hidden = !text;
    if (msg) msg.textContent = text;
    if (btn) btn.hidden = !(text && onRetry);
  });
}

// ---------- in-page dialog (replaces the browser's blocking confirm box) ----------
/**
 * confirmDialog({ title, body, confirmText, cancelText, danger, input:{label, required, maxLength} })
 * Resolves { ok, value }.
 */
export function confirmDialog({ title, body, confirmText = '확인', cancelText = '취소', danger = false, input = null }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const titleId = `dlg-t-${Math.random().toString(36).slice(2, 8)}`;
    let field = null;
    let errorEl = null;
    if (input) {
      const fid = `${titleId}-in`;
      field = h('textarea', { id: fid, class: 'input', rows: '3', maxlength: String(input.maxLength || 200) });
      errorEl = h('p', { class: 'field-error', hidden: true, role: 'alert' });
      field = h('div', { class: 'field' }, h('label', { for: fid, text: input.label }), field, errorEl);
    }
    const ok = h('button', { type: 'button', class: danger ? 'btn btn-danger' : 'btn btn-primary', text: confirmText });
    const cancel = h('button', { type: 'button', class: 'btn btn-ghost', text: cancelText });
    const box = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('h2', { id: titleId, class: 'dialog-title', text: title }),
      body ? h('p', { class: 'dialog-body', text: body }) : null,
      field,
      h('div', { class: 'dialog-actions' }, cancel, ok));
    const backdrop = h('div', { class: 'dialog-backdrop' }, box);
    const siblings = [...document.body.children];
    const close = (result) => {
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      for (const s of siblings) s.removeAttribute('inert');
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close({ ok: false }); }
      if (e.key === 'Tab') { // focus trap
        const f = $$('button, textarea, input', box).filter((x) => !x.disabled);
        const first = f[0]; const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    cancel.addEventListener('click', () => close({ ok: false }));
    ok.addEventListener('click', () => {
      if (input) {
        const ta = box.querySelector('textarea');
        const value = ta.value.trim();
        if (input.required && !value) { errorEl.textContent = '내용을 입력해 주세요.'; errorEl.hidden = false; ta.focus(); return; }
        close({ ok: true, value });
      } else close({ ok: true });
    });
    for (const s of siblings) s.setAttribute('inert', '');
    document.body.append(backdrop);
    document.addEventListener('keydown', onKey, true);
    (box.querySelector('textarea') || cancel).focus();
  });
}

/** Short toast message (role=status). */
export function toast(text, kind = 'info') {
  let host = document.getElementById('toasts');
  if (!host) { host = h('div', { id: 'toasts', class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(host); }
  const t = h('div', { class: `toast toast-${kind}`, text });
  host.append(t);
  setTimeout(() => t.remove(), 4200);
}

// ---------- QR (fetched with bearer token, inserted as sanitized inline SVG) ----------
// Note: CSP default-src 'self' blocks blob:/data: image URLs, so the SVG is parsed,
// sanitized (shapes only) and imported into the page instead of <img src="blob:...">.
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_ALLOWED = new Set(['svg', 'g', 'path', 'rect', 'title']);
const ATTR_ALLOWED = new Set(['viewBox', 'width', 'height', 'd', 'x', 'y', 'fill', 'stroke', 'stroke-width', 'shape-rendering', 'transform', 'xmlns']);

function sanitizeSvg(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const src = doc.documentElement;
  if (!src || src.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) throw new Error('bad svg');
  const copy = (node) => {
    const name = node.localName;
    if (!SVG_ALLOWED.has(name)) return null;
    const out = document.createElementNS(SVG_NS, name);
    for (const a of [...node.attributes]) if (ATTR_ALLOWED.has(a.name) && !/url\s*\(|javascript:/i.test(a.value)) out.setAttribute(a.name, a.value);
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 1) { const c = copy(child); if (c) out.append(c); }
    }
    return out;
  };
  const svg = copy(src);
  if (!svg.getAttribute('viewBox') && svg.getAttribute('width') && svg.getAttribute('height')) {
    svg.setAttribute('viewBox', `0 0 ${parseFloat(svg.getAttribute('width'))} ${parseFloat(svg.getAttribute('height'))}`);
  }
  svg.removeAttribute('width'); svg.removeAttribute('height');
  return svg;
}

/** Load /api/sessions/:sid/qr.svg into container. label = accessible name. */
export async function loadQr(container, sessionId, token, label) {
  container.classList.add('qr-loading');
  try {
    const text = await request(`/api/sessions/${encodeURIComponent(sessionId)}/qr.svg`, { token, accept: 'image/svg+xml' });
    const svg = sanitizeSvg(typeof text === 'string' ? text : '');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
    svg.classList.add('qr-svg');
    render(container, svg);
  } catch (err) {
    render(container, h('p', { class: 'qr-fallback', text: 'QR을 불러오지 못했어요. 아래 입장 코드를 불러 주세요.' }));
  } finally {
    container.classList.remove('qr-loading');
  }
}

// ---------- timer ring ----------
const RING_R = 52;
const RING_C = 2 * Math.PI * RING_R;
/** Build an SVG progress ring; returns { el, update(fraction, text, urgent) }. */
export function timerRing(extraClass = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ring-svg');
  const track = document.createElementNS(SVG_NS, 'circle');
  const bar = document.createElementNS(SVG_NS, 'circle');
  for (const c of [track, bar]) { c.setAttribute('cx', '60'); c.setAttribute('cy', '60'); c.setAttribute('r', String(RING_R)); }
  track.classList.add('ring-track'); bar.classList.add('ring-bar');
  bar.setAttribute('stroke-dasharray', String(RING_C));
  bar.setAttribute('transform', 'rotate(-90 60 60)');
  svg.append(track, bar);
  const num = h('span', { class: 'ring-num' });
  const unit = h('span', { class: 'ring-unit', text: '초' });
  const el = h('div', { class: `ring ${extraClass}` }, svg, h('div', { class: 'ring-center' }, num, unit));
  return {
    el,
    update(fraction, text, urgent) {
      const f = Math.max(0, Math.min(1, fraction));
      bar.setAttribute('stroke-dashoffset', String(RING_C * (1 - f)));
      num.textContent = text;
      el.classList.toggle('is-urgent', !!urgent);
    },
  };
}

/** Small accessible bar (width via CSSOM custom property). */
export function bar(fraction, extraClass = '') {
  const fill = h('span', { class: 'bar-fill' });
  setVar(fill, '--pct', `${Math.round(Math.max(0, Math.min(1, fraction || 0)) * 100)}%`);
  return h('span', { class: `bar ${extraClass}`, 'aria-hidden': 'true' }, fill);
}

// ---------- optional sound / vibration (default off) ----------
const FX_KEY = 'sb60.fx';
export const fx = {
  get prefs() {
    try { return { sound: false, vibrate: false, ...JSON.parse(localStorage.getItem(FX_KEY) || '{}') }; } catch { return { sound: false, vibrate: false }; }
  },
  set(p) { try { localStorage.setItem(FX_KEY, JSON.stringify({ ...this.prefs, ...p })); } catch { /* ignore */ } },
  _ctx: null,
  tick(freq = 660) {
    if (!this.prefs.sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this._ctx = this._ctx || new Ctx();
      const ctx = this._ctx;
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
      o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.2);
    } catch { /* ignore */ }
  },
  buzz(ms = 40) { if (this.prefs.vibrate && navigator.vibrate) { try { navigator.vibrate(ms); } catch { /* ignore */ } } },
};

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
