// Player (trainee) phone screen. Contract: docs/TRD.md §5 (PlayerState, AnswerAck, PlayerResult).
// Never shows correct/incorrect during play; only "제출됨 · 서버 확인" after the server accepts.
import { api, longPoll, serverNow, newIdempotencyKey } from './api.js';
import {
  h, $, $$, render, showScreen, announce, MODES, ROLE_LABELS, modeTitle, fmtSeconds, pct, spacedCode,
  normalizeCode, CODE_RE, setDemoBanner, wireNetworkBanner, timerRing, bar, fx, toast,
} from './ui.js';

// ---------- local storage (token per session, for reconnect) ----------
const LS_PREFIX = 'sb60.player.';
const LS_LAST = 'sb60.lastSession';
const storage = {
  save(entry) {
    try { localStorage.setItem(LS_PREFIX + entry.sessionId, JSON.stringify(entry)); localStorage.setItem(LS_LAST, entry.sessionId); } catch { /* private mode */ }
  },
  load(sid) { try { return JSON.parse(localStorage.getItem(LS_PREFIX + sid) || 'null'); } catch { return null; } },
  all() {
    const out = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LS_PREFIX)) { const v = storage.load(k.slice(LS_PREFIX.length)); if (v && v.playerToken) out.push(v); }
      }
    } catch { /* ignore */ }
    return out;
  },
  byCode(code) { return storage.all().filter((e) => e.joinCode === code).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))[0] || null; },
  last() { try { const sid = localStorage.getItem(LS_LAST); return sid ? storage.load(sid) : null; } catch { return null; } },
  remove(sid) { try { localStorage.removeItem(LS_PREFIX + sid); if (localStorage.getItem(LS_LAST) === sid) localStorage.removeItem(LS_LAST); } catch { /* ignore */ } },
};

// ---------- state ----------
const S = {
  entry: null,       // { sessionId, playerToken, playerId, alias, joinCode, showAlias, savedAt }
  poller: null,
  ps: null,          // last PlayerState
  screen: null,
  local: null,       // { roundId, nextIndex, answeredCount, skippedCount, finished, question }
  pending: null,     // { roundId, questionId, optionId, idempotencyKey, tries }
  inflight: false,
  retryTimer: null,
  results: new Map(), // roundId -> PlayerResult
  lastResultRoundId: null,
  viewingResult: false,
  practiceFeedback: null, // { questionId, data, optionId }
  boundaryPoked: new Set(),
  urgentAnnounced: null,
  lockNote: '',
};

const joinCodeFromUrl = (() => {
  const p = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  return normalizeCode(p.get('c') || p.get('code') || hash.get('c') || '');
})();

const token = () => (S.entry ? S.entry.playerToken : '');

function go(name) {
  $('#loading').hidden = true;
  if (S.screen === name) return;
  S.screen = name;
  showScreen(name);
}

// ---------- join ----------
const codeInput = $('#join-code');
const joinError = $('#join-error');
let checkedCode = null;

function showJoinError(msg) { joinError.textContent = msg; joinError.hidden = !msg; }

async function checkCode(code) {
  try {
    const r = await api.get(`/api/join/${encodeURIComponent(code)}`);
    checkedCode = r && r.ok !== false ? code : null;
    if (r && r.contentLabel !== undefined) setDemoBanner(r.contentLabel);
    return !!checkedCode;
  } catch (err) {
    checkedCode = null;
    if (err.isNotFound) showJoinError('이 코드로 열린 수업을 찾지 못했어요. 코드를 다시 확인해 주세요.');
    else showJoinError(err.message);
    return false;
  }
}

async function showJoin(code) {
  go('join');
  const last = storage.last();
  $('#resume-box').hidden = !(last && last.playerToken && (!code || last.joinCode !== code));
  if (code) {
    codeInput.value = code;
    if (await checkCode(code)) {
      // one-tap join: hide the code field, show what was scanned
      $('#code-field').hidden = true;
      render($('#code-ready'), '참가 코드 ', h('strong', { class: 'num', text: spacedCode(code) }), ' 확인됨 · 아래 버튼만 누르면 입장해요.');
      $('#code-ready').hidden = false;
      $('#join-btn').focus();
    } else {
      $('#code-field').hidden = false;
      $('#code-ready').hidden = true;
    }
  }
}

codeInput.addEventListener('input', () => {
  const v = normalizeCode(codeInput.value);
  if (v !== codeInput.value) codeInput.value = v;
  showJoinError('');
});

$('#join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = normalizeCode(codeInput.value);
  if (!CODE_RE.test(code)) { showJoinError('코드 6자리를 확인해 주세요. 0·O·1·I는 쓰지 않아요.'); $('#code-field').hidden = false; codeInput.focus(); return; }
  const aliasRaw = $('#alias').value.trim().replace(/\s+/g, ' ');
  if (aliasRaw && (aliasRaw.length > 12 || !/^[가-힣A-Za-z0-9 ]+$/.test(aliasRaw))) {
    showJoinError('별명은 한글·영문·숫자로 12자까지 쓸 수 있어요.');
    $('details.more').open = true; $('#alias').focus(); return;
  }
  const btn = $('#join-btn');
  btn.disabled = true; btn.textContent = '입장하는 중…';
  showJoinError('');
  try {
    const showAlias = $('#consent').checked;
    const body = { joinCode: code, showAlias };
    if (aliasRaw) body.alias = aliasRaw;
    const r = await api.post('/api/join', body);
    S.entry = { sessionId: r.sessionId, playerToken: r.playerToken, playerId: r.playerId, alias: r.alias, joinCode: code, showAlias, savedAt: Date.now() };
    storage.save(S.entry);
    history.replaceState(null, '', `/play.html?c=${encodeURIComponent(code)}`);
    startSession();
  } catch (err) {
    showJoinError(err.isNotFound ? '이 코드로 열린 수업을 찾지 못했어요. 코드를 다시 확인해 주세요.' : err.message);
  } finally {
    btn.disabled = false; btn.textContent = '입장하기';
  }
});

$('#resume-btn').addEventListener('click', () => {
  const last = storage.last();
  if (!last) return;
  S.entry = last;
  history.replaceState(null, '', `/play.html?c=${encodeURIComponent(last.joinCode || '')}`);
  startSession();
});

$('#err-retry').addEventListener('click', () => { history.replaceState(null, '', '/play.html'); showJoin(''); $('#code-field').hidden = false; codeInput.focus(); });

// ---------- session / polling ----------
function startSession() {
  if (S.poller) S.poller.stop();
  $('#loading').hidden = false;
  S.poller = longPoll({
    url: (q) => `/api/play/state${q ? `?${q}` : ''}`,
    token,
    onData: handleState,
    onError: () => {},
    onFatal: (err) => {
      const sid = S.entry && S.entry.sessionId;
      if (sid) storage.remove(sid);
      S.entry = null;
      $('#me-alias').hidden = true;
      if (S.ps && (S.ps.state === 'ENDED' || err.isAuth)) { go('ended'); return; } // tokens are revoked when the session ends
      if (!S.ps && joinCodeFromUrl) { // stale saved token: just join again
        showJoin(joinCodeFromUrl).then(() => showJoinError('이전 입장 정보가 만료되어 다시 입장해야 해요.'));
        return;
      }
      $('#err-msg').textContent = err.isAuth
        ? '수업이 끝났거나 입장 정보가 만료되었어요. 코드를 다시 넣어 입장해 주세요.'
        : '수업을 찾지 못했어요. 코드를 다시 확인해 주세요.';
      go('error');
    },
  });
}

function handleState(ps) {
  if (!ps) return;
  S.ps = ps;
  if (ps.me && S.entry) {
    S.entry.alias = ps.me.alias; S.entry.showAlias = !!ps.me.showAlias; storage.save(S.entry);
    const pill = $('#me-alias');
    pill.textContent = `내 별명 · ${ps.me.alias}`; pill.hidden = false;
    syncConsent(!!ps.me.showAlias);
  }
  if (ps.state === 'ENDED') {
    if (S.poller) S.poller.stop();
    if (S.entry) storage.remove(S.entry.sessionId);
    go('ended');
    return;
  }
  route();
}

function route() {
  const ps = S.ps;
  if (!ps) return;
  const round = ps.round;
  const now = serverNow();
  if (!round || round.state === 'DRAFT' || round.state === 'LOBBY') {
    if (S.viewingResult && S.lastResultRoundId && S.results.has(S.lastResultRoundId)) { showResults(S.lastResultRoundId); return; }
    renderLobby(ps); go('lobby'); return;
  }
  S.viewingResult = false;
  switch (round.state) {
    case 'COUNTDOWN':
      if (round.startAt && now >= round.startAt) { pokeOnce(`start-${round.roundId}`); renderCountdown(round); go('countdown'); }
      else { renderCountdown(round); go('countdown'); }
      return;
    case 'PLAYING':
      if (round.endAt && now >= round.endAt && !S.pending) { showLocked(); pokeOnce(`end-${round.roundId}`, 400); return; }
      syncPlay(ps);
      return;
    case 'LOCKED':
      if (S.pending && S.pending.roundId === round.roundId) { S.lockNote = '마지막 답은 마감 전에 서버 확인을 받지 못해 반영되지 않았을 수 있어요.'; clearPending(); }
      showLocked();
      return;
    case 'RESULTS':
      clearPending();
      loadResult(round.roundId);
      return;
    case 'CANCELLED':
      clearPending();
      $('#can-reason').textContent = round.cancelled && round.cancelled.reason ? `사유: ${round.cancelled.reason}` : '';
      go('cancelled');
      return;
    default:
      renderLobby(ps); go('lobby');
  }
}

function pokeOnce(key, delay = 0) {
  if (S.boundaryPoked.has(key)) return;
  S.boundaryPoked.add(key);
  setTimeout(() => S.poller && S.poller.poke(), delay);
}

// ---------- lobby ----------
function renderLobby(ps) {
  const round = ps.round;
  $('#lobby-alias').textContent = ps.me ? `내 별명 · ${ps.me.alias}` : '';
  const gameBox = $('#lobby-game');
  if (round && MODES[round.mode]) {
    const m = MODES[round.mode];
    render(gameBox,
      h('p', { class: 'eyebrow', text: `${m.no} · ${m.en}` }),
      h('h2', { text: m.title }),
      h('p', { text: m.how }),
      h('p', { class: 'muted small', text: `제한시간 ${round.durationSec}초 · ${round.total}문항 중 풀 수 있는 만큼. 틀려도 감점은 없어요.` }));
    gameBox.hidden = false;
    $('#lobby-wait').textContent = '강사가 시작하기를 기다리는 중';
  } else {
    gameBox.hidden = true;
    $('#lobby-wait').textContent = '다음 라운드를 기다리는 중';
  }
  $('#last-result-box').hidden = !S.lastResultRoundId;
  renderPractice(ps.practice);
}

function renderPractice(practice) {
  const box = $('#practice-card');
  const q = practice && practice.on ? practice.question : null;
  if (!q) { box.hidden = true; box.replaceChildren(); delete box.dataset.qid; delete box.dataset.fb; S.practiceFeedback = null; return; }
  const fb = S.practiceFeedback && S.practiceFeedback.questionId === q.questionId ? S.practiceFeedback : null;
  if (box.dataset.qid === q.questionId && box.dataset.fb === String(!!fb)) return; // unchanged
  box.dataset.qid = q.questionId; box.dataset.fb = String(!!fb);
  const opts = h('div', { class: 'options', role: 'group', 'aria-labelledby': 'practice-prompt' },
    q.options.map((o, i) => h('button', {
      type: 'button', class: 'opt', disabled: !!fb,
      on: { click: () => answerPractice(q, o.optionId) },
    }, h('span', { class: 'opt-key', 'aria-hidden': 'true', text: 'ABC'[i] }), h('span', { text: o.label }))));
  let feedback = null;
  if (fb) {
    const d = fb.data || {};
    feedback = h('div', { class: 'note stack', role: 'status' },
      h('p', { text: typeof d.correct === 'boolean' ? (d.correct ? '맞았어요. 본 게임에서도 이렇게 고르면 돼요.' : '연습이니 괜찮아요. 정답을 확인해 보세요.') : '연습 답을 보냈어요.' }),
      d.correctLabel ? h('p', {}, '정답: ', h('strong', { text: d.correctLabel })) : null,
      d.explanation ? h('p', { class: 'small', text: d.explanation }) : null);
  }
  render(box,
    h('span', { class: 'q-badge', text: '연습 문제 · 점수에 들어가지 않아요' }),
    q.promptMeta && q.promptMeta.roleLabel ? h('p', { class: 'small muted', text: q.promptMeta.roleLabel }) : null,
    h('p', { id: 'practice-prompt', class: `q-prompt${q.prompt.length > 40 ? ' is-long' : ''}`, text: q.prompt }),
    opts, feedback);
  box.hidden = false;
}

async function answerPractice(q, optionId) {
  try {
    const data = await api.post('/api/play/practice-answer', { optionId }, { token: token() });
    S.practiceFeedback = { questionId: q.questionId, data, optionId };
  } catch (err) {
    toast(err.message, 'warn');
    return;
  }
  renderPractice(S.ps && S.ps.practice);
}

$('#last-result-btn').addEventListener('click', () => { if (S.lastResultRoundId) { S.viewingResult = true; showResults(S.lastResultRoundId); } });
$('#res-back').addEventListener('click', () => { S.viewingResult = false; S.screen = null; route(); });

// ---------- countdown ----------
function renderCountdown(round) {
  if (S.cdRound !== round.roundId) { S.cdRound = round.roundId; lastCd = null; }
  $('#cd-game').textContent = modeTitle(round.mode);
}

// ---------- play ----------
const ring = timerRing();
$('#play-ring').append(ring.el);
const finRing = timerRing();
$('#fin-ring').append(finRing.el);

function syncPlay(ps) {
  const round = ps.round;
  const play = ps.play;
  if (!S.local || S.local.roundId !== round.roundId) {
    clearPending();
    S.lockNote = '';
    S.local = { roundId: round.roundId, nextIndex: -1, answeredCount: 0, skippedCount: 0, finished: false, question: null };
  }
  $('#prog-total').textContent = String(round.total || 0);
  if (!play) { // server has not switched to PLAYING view yet
    go('play');
    if (!S.local.question) render($('#q-host'), h('div', { class: 'q-card' }, h('p', { class: 'q-prompt', text: '문제를 불러오는 중…' })));
    pokeOnce(`noplay-${round.roundId}-${ps.version}`, 600);
    return;
  }
  if (S.pending || S.inflight) return; // the ack will move us on
  if (play.nextIndex >= S.local.nextIndex) applyProgress(play, play.question);
}

function applyProgress(p, question) {
  const L = S.local;
  const changed = !L.question || !question || L.question.questionId !== question.questionId;
  L.nextIndex = p.nextIndex; L.answeredCount = p.answeredCount; L.skippedCount = p.skippedCount; L.finished = !!p.finished;
  L.question = question || null;
  $('#prog-ans').textContent = String(L.answeredCount);
  $('#prog-skip').textContent = String(L.skippedCount);
  if (L.finished || !question) {
    $('#fin-count').textContent = `응답 ${L.answeredCount} · 건너뜀 ${L.skippedCount}`;
    go('finished');
    return;
  }
  $('#prog-now').textContent = String(Math.min((question.index ?? L.nextIndex) + 1, (S.ps.round && S.ps.round.total) || Infinity));
  const wasPlay = S.screen === 'play';
  go('play');
  if (changed || !$('#q-host').firstChild || !wasPlay) renderQuestion(question, !wasPlay);
}

function renderQuestion(q, firstFocus) {
  const mode = q.mode || (S.ps.round && S.ps.round.mode);
  const m = MODES[mode] || { title: '문제', how: '' };
  const role = q.promptMeta && (q.promptMeta.roleLabel || ROLE_LABELS[q.promptMeta.role]);
  const buttons = q.options.map((o, i) => h('button', {
    type: 'button', class: 'opt', 'data-opt': o.optionId,
    on: { click: () => submit(o.optionId) },
  }, h('span', { class: 'opt-key', 'aria-hidden': 'true', text: 'ABC'[i] }), h('span', { text: o.label })));
  const card = h('div', { class: 'q-card enter' },
    h('span', { class: 'q-badge', text: role ? `${role}` : m.title }),
    h('p', { id: 'q-prompt', class: `q-prompt${q.prompt.length > 48 ? ' is-long' : ''}`, tabindex: '-1', text: q.prompt }),
    h('p', { class: 'small muted', text: m.how }),
    h('div', { class: 'options', role: 'group', 'aria-labelledby': 'q-prompt' }, buttons),
    h('div', { class: 'skip-row' }, h('button', { type: 'button', class: 'btn btn-ghost', 'data-skip': '', text: '건너뛰기', on: { click: () => submit(null) } })));
  const host = $('#q-host');
  const hadFocus = host.contains(document.activeElement) || firstFocus;
  render(host, card);
  if (hadFocus) $('#q-prompt').focus({ preventScroll: true });
}

function setOptionsDisabled(disabled, chosen) {
  for (const b of $$('#q-host button')) {
    b.disabled = disabled;
    if (chosen !== undefined && (b.dataset.opt === chosen || (chosen === null && b.hasAttribute('data-skip')))) b.setAttribute('aria-busy', 'true');
    if (!disabled) b.removeAttribute('aria-busy');
  }
}

function setStatus(text, kind = '') {
  const el = $('#submit-status');
  el.textContent = text;
  el.className = `submit-status${kind ? ` is-${kind}` : ''}`;
}

function submit(optionId) {
  const L = S.local;
  if (S.pending || !L || !L.question) return;
  S.pending = { roundId: L.roundId, questionId: L.question.questionId, optionId, idempotencyKey: newIdempotencyKey(), tries: 0 };
  setOptionsDisabled(true, optionId);
  setStatus('보내는 중…', 'pending');
  fx.buzz(20);
  sendPending();
}

async function sendPending() {
  const p = S.pending;
  if (!p || S.inflight) return;
  S.inflight = true;
  p.tries += 1;
  clearTimeout(S.retryTimer);
  try {
    const ack = await api.post('/api/play/answer', {
      roundId: p.roundId, questionId: p.questionId, optionId: p.optionId, idempotencyKey: p.idempotencyKey,
    }, { token: token(), timeout: 8000 });
    S.inflight = false;
    if (S.pending !== p) return;
    S.pending = null;
    $('#pending-box').hidden = true;
    handleAck(ack);
  } catch (err) {
    S.inflight = false;
    if (S.pending !== p) return;
    if (err.isAuth) { clearPending(); S.poller && S.poller.poke(); return; }
    if (err.network || err.status === 429 || err.status >= 500) {
      // Not confirmed: keep the same idempotencyKey and retry. Never pretend it was saved.
      setStatus('서버 확인 대기 중 · 아직 반영되지 않았어요', 'pending');
      $('#pending-msg').textContent = err.status === 429
        ? '요청이 몰려 잠시 기다리는 중이에요. 같은 답을 자동으로 다시 보내요.'
        : '연결이 불안정해 답을 확인받지 못했어요. 같은 답을 자동으로 다시 보내요.';
      $('#pending-box').hidden = false;
      const round = S.ps && S.ps.round;
      const afterEnd = round && round.endAt && serverNow() > round.endAt + 5000;
      if (!afterEnd || p.tries < 3) S.retryTimer = setTimeout(sendPending, Math.min(1000 * 2 ** (p.tries - 1), 5000));
      return;
    }
    // 4xx other than auth: resync with the server.
    clearPending();
    setStatus(err.message, 'pending');
    S.poller && S.poller.poke();
  }
}

$('#retry-btn').addEventListener('click', () => { clearTimeout(S.retryTimer); sendPending(); });

function clearPending() {
  clearTimeout(S.retryTimer);
  S.pending = null;
  $('#pending-box').hidden = true;
}

function handleAck(ack) {
  if (ack.accepted) {
    setStatus('제출됨 · 서버 확인', 'ok');
    applyProgress(ack, ack.nextQuestion);
    return;
  }
  switch (ack.reason) {
    case 'LOCKED':
      S.lockNote = '마감 뒤에 도착한 답은 반영되지 않았어요.';
      showLocked();
      S.poller && S.poller.poke();
      break;
    case 'OUT_OF_ORDER':
      setStatus('이미 처리된 문항이에요. 현재 문항으로 맞췄어요.');
      if (ack.nextQuestion || ack.finished) applyProgress(ack, ack.nextQuestion);
      else S.poller && S.poller.poke();
      break;
    case 'BAD_OPTION':
      setStatus('보기를 다시 골라 주세요.', 'pending');
      setOptionsDisabled(false);
      break;
    default: // NOT_PLAYING, STALE_ROUND
      setStatus('라운드 상태를 다시 확인하는 중이에요.', 'pending');
      S.poller && S.poller.poke();
  }
}

// keyboard shortcuts on desktop: 1/2/3 choose, 0 or S skip
document.addEventListener('keydown', (e) => {
  if (S.screen !== 'play' || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.target && /input|textarea/i.test(e.target.tagName)) return;
  const btns = $$('#q-host .opt');
  const i = ['1', '2', '3'].indexOf(e.key);
  if (i >= 0 && btns[i] && !btns[i].disabled) { e.preventDefault(); btns[i].click(); }
});

// ---------- locked / results ----------
function showLocked() {
  $('#lock-msg').textContent = S.lockNote || '서버가 답안을 모으고 있어요. 강사가 결과를 공개하면 내 결과가 나와요.';
  go('locked');
}

const resultLoading = new Set();
async function loadResult(roundId) {
  if (S.results.has(roundId)) { showResults(roundId); return; }
  if (resultLoading.has(roundId)) return;
  resultLoading.add(roundId);
  showLocked();
  try {
    const r = await api.get(`/api/play/result?roundId=${encodeURIComponent(roundId)}`, { token: token() });
    S.results.set(roundId, r);
    S.lastResultRoundId = roundId;
    showResults(roundId);
  } catch (err) {
    setTimeout(() => { resultLoading.delete(roundId); if (S.ps && S.ps.round && S.ps.round.roundId === roundId && S.ps.round.state === 'RESULTS') loadResult(roundId); }, 2000);
    return;
  }
  resultLoading.delete(roundId);
}

function showResults(roundId) {
  const r = S.results.get(roundId);
  if (!r) return;
  $('#res-game').textContent = modeTitle(r.mode);
  render($('#res-stats'),
    stat(`${r.score}`, '맞힌 문항(점수)'),
    stat(`${r.answered}`, '응답한 문항'),
    stat(pct(r.accuracy), '정확도'));
  const badge = $('#res-badge');
  if (r.isCoWinner) {
    const consent = S.entry && S.entry.showAlias;
    badge.textContent = consent
      ? '이번 라운드 최다 정답이에요! 동점이면 모두 공동 1위예요.'
      : '이번 라운드 최다 정답이에요! 별명 표시를 허용하지 않아 화면에는 "비공개 참가자"로 나와요.';
    badge.hidden = false;
  } else if (r.answered === 0) {
    badge.textContent = '이번 라운드에는 응답이 없었어요. 해설을 보면서 다음 라운드를 준비해요.';
    badge.hidden = false;
  } else badge.hidden = true;

  const prin = $('#res-principles');
  const rows = (r.byPrinciple || []).filter((p) => p.asked > 0);
  render(prin, rows.length ? rows.map((p) => h('div', { class: 'prin-row' },
    h('span', { class: 'small' }, h('strong', { text: p.shortTitle || p.principleId }), ` (${p.principleId})`),
    h('span', { class: 'small num', text: `${p.correct} / ${p.asked}` }),
    bar(p.asked ? p.correct / p.asked : 0)))
    : h('p', { class: 'muted small', text: '이번 라운드에 푼 문항이 없어요.' }));

  const review = $('#res-review');
  const items = r.review || [];
  render(review,
    items.length ? items.map((it) => h('div', { class: 'review-item stack' },
      h('p', { class: 'small muted', text: it.principleId ? `원칙 ${it.principleId}` : '' }),
      h('p', { text: it.prompt }),
      h('div', { class: 'row' },
        h('span', { class: 'tag tag-mine', text: it.yourOptionLabel ? `내 선택: ${it.yourOptionLabel}` : '건너뜀' }),
        h('span', { class: 'tag tag-answer', text: `정답: ${it.correctLabel}` })),
      it.explanation ? h('p', { class: 'small', text: it.explanation }) : null))
      : h('p', { class: 'muted small', text: r.answered > 0 ? '푼 문항을 모두 맞혔어요.' : '복습할 문항이 없어요.' }),
    r.unanswered > 0 ? h('p', { class: 'muted small', text: `시간 안에 보지 못한 문항 ${r.unanswered}개는 강사 해설 화면에서 함께 봐요.` }) : null);

  const inLobby = S.ps && (!S.ps.round || S.ps.round.roundId !== roundId);
  $('#res-back').hidden = !inLobby;
  $('#res-wait').textContent = inLobby ? '새 라운드 대기실이 열렸어요' : '다음 라운드를 기다리는 중';
  go('results');
}

function stat(num, label) {
  return h('div', { class: 'stat' }, h('span', { class: 'stat-num num', text: num }), h('span', { class: 'stat-label', text: label }));
}

// ---------- consent ----------
function syncConsent(on) { for (const c of $$('[data-consent]')) c.checked = on; }
for (const c of $$('[data-consent]')) {
  c.addEventListener('change', async () => {
    const want = c.checked;
    try {
      const r = await api.post('/api/play/consent', { showAlias: want }, { token: token() });
      const on = r && typeof r.showAlias === 'boolean' ? r.showAlias : want;
      if (S.entry) { S.entry.showAlias = on; storage.save(S.entry); }
      syncConsent(on);
      announce(on ? '결과 화면 별명 표시를 허용했어요.' : '별명 표시를 껐어요. 바로 반영돼요.');
      if (S.screen === 'results' && S.lastResultRoundId) showResults(S.lastResultRoundId);
    } catch (err) {
      syncConsent(!want);
      toast(`설정을 바꾸지 못했어요. ${err.message}`, 'warn');
    }
  });
}

// ---------- sound / vibration preferences ----------
const vib = $('#fx-vibrate');
const snd = $('#fx-sound');
vib.checked = fx.prefs.vibrate; snd.checked = fx.prefs.sound;
vib.addEventListener('change', () => fx.set({ vibrate: vib.checked }));
snd.addEventListener('change', () => { fx.set({ sound: snd.checked }); if (snd.checked) fx.tick(); });
if (!('vibrate' in navigator)) vib.closest('label').hidden = true;

// ---------- ticker (display only; the server decides) ----------
let lastCd = null;
setInterval(() => {
  const round = S.ps && S.ps.round;
  if (!round) return;
  const now = serverNow();
  if (S.screen === 'countdown' && round.startAt) {
    const left = round.startAt - now;
    const n = left > 0 ? Math.min(3, Math.ceil(left / 1000)) : 0;
    if (n !== lastCd) {
      lastCd = n;
      const el = $('#cd-num');
      el.textContent = n > 0 ? String(n) : '시작!';
      el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
      fx.tick(n > 0 ? 660 : 880); fx.buzz(n > 0 ? 30 : 80);
    }
    if (left <= 0) pokeOnce(`start-${round.roundId}`);
  }
  if ((S.screen === 'play' || S.screen === 'finished') && round.endAt) {
    const total = (round.durationSec || 60) * 1000;
    const left = round.endAt - now;
    const urgent = left <= 10000 && left > 0;
    const text = String(fmtSeconds(left));
    ring.update(left / total, text, urgent);
    finRing.update(left / total, text, urgent);
    $('#urgent').hidden = !urgent;
    if (urgent && S.urgentAnnounced !== round.roundId) { S.urgentAnnounced = round.roundId; announce('10초 남았어요.'); fx.buzz(60); }
    if (left <= 0) {
      if (!S.pending) showLocked();
      pokeOnce(`end-${round.roundId}`, 400);
    }
  }
}, 200);

wireNetworkBanner(() => { if (S.pending) sendPending(); if (S.poller) S.poller.poke(); });

// ---------- boot ----------
(function boot() {
  const saved = joinCodeFromUrl ? storage.byCode(joinCodeFromUrl) : null;
  if (saved) { S.entry = saved; startSession(); return; }
  showJoin(joinCodeFromUrl);
  if (!joinCodeFromUrl) codeInput.focus();
})();

