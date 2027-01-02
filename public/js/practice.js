// Solo practice (untimed, unscored). Needs a player token from an earlier join (TRD §5 /api/practice/*).
import { api, health } from './api.js';
import { h, $, render, showScreen, MODES, ROLE_LABELS, setDemoBanner, wireNetworkBanner, toast } from './ui.js';

const LS_PREFIX = 'sb60.player.';
const LS_LAST = 'sb60.lastSession';

function findEntry() {
  try {
    const last = localStorage.getItem(LS_LAST);
    const e = last ? JSON.parse(localStorage.getItem(LS_PREFIX + last) || 'null') : null;
    if (e && e.playerToken) return e;
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LS_PREFIX)) { const v = JSON.parse(localStorage.getItem(k) || 'null'); if (v && v.playerToken) return v; }
    }
  } catch { /* ignore */ }
  return null;
}

const X = { entry: findEntry(), deck: null, i: 0, ok: 0, done: 0, answered: false, lastParams: null };

function go(name) { $('#loading').hidden = true; showScreen(name); }

function renderModes() {
  render($('#mode-list'), Object.entries(MODES).map(([key, m], idx) => h('label', { class: 'card game-card stack', for: `m-${key}` },
    h('input', { type: 'radio', name: 'mode', id: `m-${key}`, value: key, checked: idx === 0 }),
    h('span', { class: 'eyebrow', text: `${m.no} · ${m.en}` }),
    h('span', { class: 'entry-title', text: m.title }),
    h('span', { class: 'small', text: m.purpose }),
    h('span', { class: 'picked small', text: '✓ 선택됨' }))));
}

function blocked(err) {
  $('#pb-msg').textContent = err && err.message && err.status === 403 && !/권한/.test(err.message)
    ? err.message : '라운드가 진행되는 동안에는 혼자 연습을 잠시 멈춰요. 수업 화면으로 돌아가 주세요.';
  if (X.entry && X.entry.joinCode) $('#pb-back').href = `/play.html?c=${encodeURIComponent(X.entry.joinCode)}`;
  go('blocked');
}

async function loadDeck(params) {
  X.lastParams = params;
  const btn = $('#pick-btn'); btn.disabled = true;
  const err = $('#pick-error'); err.hidden = true;
  try {
    const q = new URLSearchParams(params).toString();
    const d = await api.get(`/api/practice/deck?${q}`, { token: X.entry.playerToken });
    const deck = d && (d.questions ? d : d.deck);
    if (!deck || !Array.isArray(deck.questions) || !deck.questions.length) throw new Error('연습 문항을 불러오지 못했어요.');
    X.deck = deck; X.i = 0; X.ok = 0; X.done = 0;
    $('#pq-total').textContent = String(deck.questions.length);
    showQuestion();
  } catch (e) {
    if (e.status === 403) { blocked(e); return; }
    if (e.status === 401) { X.entry = null; go('need-code'); return; }
    err.textContent = e.message; err.hidden = false;
  } finally { btn.disabled = false; }
}

function showQuestion() {
  const q = X.deck.questions[X.i];
  X.answered = false;
  $('#pq-now').textContent = String(X.i + 1);
  $('#pq-ok').textContent = String(X.ok);
  $('#pq-feedback').hidden = true;
  $('#pq-next').hidden = true;
  const mode = q.mode || X.deck.mode;
  const m = MODES[mode] || { title: '연습', how: '' };
  const role = q.promptMeta && (q.promptMeta.roleLabel || ROLE_LABELS[q.promptMeta.role]);
  render($('#pq-host'), h('div', { class: 'q-card enter' },
    h('span', { class: 'q-badge', text: role || m.title }),
    h('p', { id: 'pq-prompt', class: `q-prompt${q.prompt.length > 48 ? ' is-long' : ''}`, tabindex: '-1', text: q.prompt }),
    h('p', { class: 'small muted', text: m.how }),
    h('div', { class: 'options', role: 'group', 'aria-labelledby': 'pq-prompt' },
      q.options.map((o, i) => h('button', { type: 'button', class: 'opt', 'data-opt': o.optionId, on: { click: () => check(q, o) } },
        h('span', { class: 'opt-key', 'aria-hidden': 'true', text: 'ABC'[i] }), h('span', { text: o.label }))))));
  go('q');
  $('#pq-prompt').focus({ preventScroll: true });
}

async function check(q, opt) {
  if (X.answered) return;
  X.answered = true;
  for (const b of document.querySelectorAll('#pq-host .opt')) b.disabled = true;
  try {
    const r = await api.post('/api/practice/check', { deckId: X.deck.deckId, questionId: q.questionId, optionId: opt.optionId }, { token: X.entry.playerToken });
    X.done += 1;
    if (r.correct) X.ok += 1;
    $('#pq-ok').textContent = String(X.ok);
    render($('#pq-feedback'),
      h('p', { class: 'entry-title', text: r.correct ? '맞았어요' : '아쉬워요, 다시 확인해 봐요' }),
      h('div', { class: 'row' },
        h('span', { class: 'tag tag-mine', text: `내 선택: ${opt.label}` }),
        r.correctLabel ? h('span', { class: 'tag tag-answer', text: `정답: ${r.correctLabel}` }) : null),
      r.explanation ? h('p', { class: 'small', text: r.explanation }) : null);
    $('#pq-feedback').hidden = false;
    const last = X.i >= X.deck.questions.length - 1;
    const next = $('#pq-next');
    next.textContent = last ? '결과 보기' : '다음 문제';
    next.hidden = false; next.focus();
  } catch (e) {
    X.answered = false;
    for (const b of document.querySelectorAll('#pq-host .opt')) b.disabled = false;
    if (e.status === 403) { blocked(e); return; }
    toast(e.message, 'warn');
  }
}

$('#pq-next').addEventListener('click', () => {
  if (X.i >= X.deck.questions.length - 1) { finish(); return; }
  X.i += 1; showQuestion();
});
$('#pq-quit').addEventListener('click', finish);
function finish() {
  $('#pd-sum').textContent = `${X.done}문항을 풀고 ${X.ok}문항을 맞혔어요.`;
  go('done');
}
$('#pd-again').addEventListener('click', () => go('pick'));
$('#pb-retry').addEventListener('click', () => { if (X.lastParams) loadDeck(X.lastParams); else go('pick'); });

$('#pick-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const mode = (document.querySelector('input[name="mode"]:checked') || {}).value || 'principle_match';
  const difficulty = (document.querySelector('input[name="diff"]:checked') || {}).value || 'normal';
  loadDeck({ mode, difficulty });
});

wireNetworkBanner(null);
health().then((hh) => setDemoBanner(hh && hh.contentLabel));
renderModes();
go(X.entry ? 'pick' : 'need-code');
