// Projector (16:9) screen. Read-only projector token. Contract: docs/TRD.md §5 ProjectorState.
import { longPoll, serverNow } from './api.js';
import {
  h, $, render, showScreen, announce, MODES, modeTitle, fmtSeconds, pct, spacedCode,
  setDemoBanner, wireNetworkBanner, loadQr, timerRing, bar, setVar,
} from './ui.js';

const SS_KEY = 'sb60.projector';
const P = { token: null, poller: null, st: null, screen: null, qrFor: null, pages: [], page: 0, pagesFor: null, urgentFor: null, poked: new Set() };

function go(name) {
  if (P.screen === name) return;
  P.screen = name;
  showScreen(name, document, { focus: false });
  $('#pj-pager').hidden = name !== 'results';
}

/** Accept a bare token or a whole projector URL containing #t=... */
function parseToken(v) {
  const s = String(v || '').trim();
  const m = s.match(/[#&?]t(?:oken)?=([^&\s]+)/);
  return m ? decodeURIComponent(m[1]) : s;
}

function tokenFromHash() {
  const hp = new URLSearchParams(location.hash.replace(/^#/, ''));
  const t = hp.get('t') || hp.get('token');
  if (t) history.replaceState(null, '', location.pathname + location.search); // keep the token out of the URL bar
  return t;
}

function start(token) {
  P.token = token;
  try { sessionStorage.setItem(SS_KEY, token); } catch { /* ignore */ }
  if (P.poller) P.poller.stop();
  P.poller = longPoll({
    url: (q) => `/api/projector/state${q ? `?${q}` : ''}`,
    token: () => P.token,
    onData: apply,
    onFatal: (err) => {
      try { sessionStorage.removeItem(SS_KEY); } catch { /* ignore */ }
      if (P.st && (P.st.state === 'ENDED' || err.isAuth)) { $('#pj-mini').hidden = true; go('ended'); return; }
      showEntry(err.isAuth ? '프로젝터 코드가 맞지 않거나 수업이 끝났어요. 강사 화면에서 다시 열어 주세요.' : err.message);
    },
  });
}

function showEntry(msg) {
  const e = $('#entry-error');
  e.textContent = msg || ''; e.hidden = !msg;
  $('#pj-mini').hidden = true;
  go('entry');
  $('#pj-token').focus();
}

$('#entry-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = parseToken($('#pj-token').value);
  if (!t) { showEntry('프로젝터 코드를 붙여 넣어 주세요.'); return; }
  $('#pj-token').value = '';
  start(t);
});

// ---------- rendering ----------
function apply(st) {
  if (!st) return;
  P.st = st;
  setDemoBanner(st.demoLabel || (st.round && st.round.contentLabel));
  $('#pj-mini-code').textContent = spacedCode(st.joinCode);
  $('#pj-mini-count').textContent = String(st.playerCount ?? 0);
  if (st.state === 'ENDED') { if (P.poller) P.poller.stop(); $('#pj-mini').hidden = true; go('ended'); return; }
  const r = st.round;
  const inLobby = !r || r.state === 'DRAFT' || r.state === 'LOBBY';
  $('#pj-mini').hidden = inLobby;
  if (inLobby) { renderLobby(st); go('lobby'); return; }
  switch (r.state) {
    case 'COUNTDOWN': $('#cd-h').textContent = modeTitle(r.mode); go('countdown'); break;
    case 'PLAYING': renderPlay(st); go('play'); break;
    case 'LOCKED': go('locked'); break;
    case 'RESULTS':
      if (st.results) { renderResults(st); go('results'); } else go('locked');
      break;
    case 'CANCELLED':
      $('#pj-can-reason').textContent = r.cancelled && r.cancelled.reason ? `사유: ${r.cancelled.reason}` : '';
      go('cancelled');
      break;
    default: renderLobby(st); go('lobby');
  }
}

function renderLobby(st) {
  if (P.qrFor !== st.sessionId) { P.qrFor = st.sessionId; loadQr($('#pj-qr'), st.sessionId, P.token, `참가용 QR 코드. 코드 ${st.joinCode}`); }
  $('#pj-code').textContent = spacedCode(st.joinCode);
  $('#pj-code').setAttribute('aria-label', `참가 코드 ${String(st.joinCode || '').split('').join(' ')}`);
  $('#pj-url').textContent = shortUrl(st.joinUrl);
  $('#pj-count').textContent = String(st.playerCount ?? 0);
  const extra = $('#pj-lobby-extra');
  const q = st.practice && st.practice.on ? st.practice.question : null;
  const r = st.round;
  if (q) {
    render(extra,
      h('p', { class: 'pj-label', text: '연습 문제 · 점수에 들어가지 않아요' }),
      h('p', { class: 'pj-title', text: q.prompt }),
      h('div', { class: 'stack' }, q.options.map((o, i) => h('div', { class: 'pj-practice-opt' },
        h('span', { class: 'opt-key', text: 'ABC'[i] }), h('span', { text: o.label })))));
    extra.hidden = false;
  } else if (r && MODES[r.mode]) {
    const m = MODES[r.mode];
    render(extra,
      h('p', { class: 'pj-label', text: `${m.no} · ${m.en}` }),
      h('p', { class: 'pj-title', text: m.title }),
      h('p', { class: 'pj-sub', text: `${m.how} 제한시간 ${r.durationSec}초` }));
    extra.hidden = false;
  } else { extra.hidden = true; }
}

function shortUrl(u) {
  if (!u) return '';
  try { const x = new URL(u); return `${x.host}${x.pathname}${x.search}`; } catch { return u; }
}

const ring = timerRing('pj-ring');
$('#pj-ring').append(ring.el);

function renderPlay(st) {
  $('#play-h').textContent = modeTitle(st.round.mode);
  $('#pj-fin').textContent = String((st.live && st.live.finishedPlayers) ?? 0);
  $('#pj-ans').textContent = String((st.live && st.live.answeredPlayers) ?? 0);
  $('#pj-total').textContent = String(st.playerCount ?? 0);
}

// ---------- results pages ----------
function buildPages(res) {
  const pages = ['summary'];
  if (!res.suppressed) {
    if (res.byPrinciple && res.byPrinciple.length) pages.push('principles');
    if (res.confusing && res.confusing.length) pages.push('confusing');
  }
  const ex = res.explanations || [];
  for (let i = 0; i < ex.length; i += 6) pages.push(`explain:${i}`);
  return pages;
}

function renderResults(st) {
  const res = st.results;
  if (P.pagesFor !== res.roundId) { P.pagesFor = res.roundId; P.page = 0; announce('결과가 공개됐어요.'); }
  P.pages = buildPages(res);
  P.page = Math.min(P.page, P.pages.length - 1);
  const key = P.pages[P.page];
  const host = $('#pj-results');
  if (key === 'summary') render(host, summaryPage(st, res));
  else if (key === 'principles') render(host, principlesPage(res));
  else if (key === 'confusing') render(host, confusingPage(res));
  else render(host, explainPage(res, Number(key.split(':')[1])));
  $('#pj-page').textContent = `${P.page + 1} / ${P.pages.length}`;
  $('#pj-prev').disabled = P.page === 0;
  $('#pj-next').disabled = P.page >= P.pages.length - 1;
}

function winnerCard(res) {
  const cw = res.coWinners || { aliases: [], hiddenCount: 0, none: true };
  if (cw.none) {
    return h('div', { class: 'pj-card stack' },
      h('p', { class: 'pj-h', text: '최다 정답' }),
      h('p', { class: 'pj-winner', text: '이번 라운드 승자 없음' }),
      h('p', { class: 'pj-conf-exp', text: '정답이 나오지 않았어요. 해설을 함께 보고 다음 라운드에 도전해요.' }));
  }
  const n = cw.aliases.length + cw.hiddenCount;
  return h('div', { class: 'pj-card stack' },
    h('p', { class: 'pj-h', text: '최다 정답' }),
    h('p', { class: 'pj-winner', text: `${n > 1 ? '공동 1위' : '1위'} · ${res.topScore}문항` }),
    cw.aliases.length ? h('div', { class: 'pj-aliases' }, cw.aliases.map((a) => h('span', { class: 'pj-alias', text: a }))) : null,
    cw.hiddenCount ? h('p', { class: 'pj-conf-exp', text: `비공개 참가자 ${cw.hiddenCount}명` }) : null);
}

function summaryPage(st, res) {
  const left = h('div', { class: 'pj-col' },
    h('p', { class: 'pj-title', text: `${modeTitle(res.mode)} 결과` }),
    h('p', { class: 'pj-sub', text: `참가 ${res.participants}명 · 답을 낸 사람 ${res.submittedPlayers}명` }),
    winnerCard(res));
  let right;
  if (res.suppressed) {
    right = h('div', { class: 'pj-col' }, h('div', { class: 'pj-card stack' },
      h('p', { class: 'pj-h', text: '소규모 그룹이라 통계를 숨겼어요' }),
      h('p', { class: 'pj-conf-exp', text: '참가 인원이 적으면 개인이 드러날 수 있어 점수 분포·원칙별 정답률·헷갈린 문항을 보여 주지 않아요. 다음 화면에서 해설을 함께 봐요.' })));
  } else {
    const dist = res.distribution || [];
    const max = Math.max(1, ...dist.map((d) => d.count));
    right = h('div', { class: 'pj-col' }, h('div', { class: 'pj-card stack' },
      h('p', { class: 'pj-h', text: '점수 분포 (맞힌 문항 수별 인원)' }),
      h('div', { class: 'pj-dist', role: 'img', 'aria-label': dist.map((d) => `${d.score}점 ${d.count}명`).join(', ') },
        dist.map((d) => {
          const b = h('span', { class: 'pj-dist-bar' });
          setVar(b, '--pct', `${Math.round((d.count / max) * 100)}%`);
          return h('div', { class: 'pj-dist-col' }, h('span', { class: 'pj-dist-count num', text: `${d.count}명` }), b, h('span', { class: 'pj-dist-score num', text: `${d.score}점` }));
        }))));
  }
  return [left, right];
}

function principlesPage(res) {
  return h('div', { class: 'pj-col' }, h('div', { class: 'pj-card stack' },
    h('p', { class: 'pj-h', text: '원칙별 정답률 (정답 / 응답 · 미응답)' }),
    h('div', { class: 'pj-prin' }, res.byPrinciple.map((p) => h('div', { class: 'pj-prin-row' },
      h('span', { class: 'pj-prin-name' }, `${p.shortTitle || p.principleId} `, h('span', { class: 'num', text: `(${p.principleId})` })),
      h('span', { class: 'pj-prin-rate', text: p.rate === null || p.rate === undefined ? '응답 없음' : pct(p.rate) }),
      bar(p.rate || 0),
      h('span', { class: 'pj-prin-den num', text: `정답 ${p.correct} / 응답 ${p.answered} · 미응답 ${p.unanswered}` }))))));
}

function explanationFor(res, qid) {
  const x = (res.explanations || []).find((e) => e.questionId === qid);
  return x ? x.explanation : '';
}

function confusingPage(res) {
  return h('div', { class: 'pj-col' }, h('div', { class: 'pj-card stack' },
    h('p', { class: 'pj-h', text: '많이 헷갈린 문항 TOP 3 · 함께 이유를 말해 볼까요?' }),
    h('div', { class: 'pj-conf' }, res.confusing.map((c, i) => h('div', { class: 'pj-conf-item' },
      h('p', { class: 'pj-conf-prompt' }, `${i + 1}. ${c.prompt}`),
      h('p', { class: 'pj-conf-ans' }, `정답: ${c.correctLabel}`, h('span', { class: 'pj-conf-exp', text: ` · 오답률 ${pct(c.wrongRate)} (응답 ${c.answered}명)` })),
      h('p', { class: 'pj-conf-exp', text: explanationFor(res, c.questionId) }))))));
}

function explainPage(res, from) {
  const items = (res.explanations || []).slice(from, from + 6);
  return h('div', { class: 'pj-col' }, h('div', { class: 'pj-card stack' },
    h('p', { class: 'pj-h', text: `정답과 해설 (${from + 1}~${from + items.length} / ${res.explanations.length})` }),
    h('div', { class: 'pj-exp-list' }, items.map((x) => h('div', {},
      h('p', { class: 'pj-conf-prompt', text: x.prompt }),
      h('p', { class: 'pj-conf-ans', text: `정답: ${x.correctLabel}` }),
      h('p', { class: 'pj-conf-exp', text: x.explanation }))))));
}

function turn(delta) {
  if (P.screen !== 'results' || !P.st) return;
  const n = Math.max(0, Math.min(P.pages.length - 1, P.page + delta));
  if (n === P.page) return;
  P.page = n;
  renderResults(P.st);
}
$('#pj-prev').addEventListener('click', () => turn(-1));
$('#pj-next').addEventListener('click', () => turn(1));
document.addEventListener('keydown', (e) => {
  if (e.target && /input|textarea/i.test(e.target.tagName)) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); turn(1); }
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); turn(-1); }
});

// ---------- ticker ----------
let lastCd = null;
setInterval(() => {
  const r = P.st && P.st.round;
  if (!r) return;
  const now = serverNow();
  if (P.screen === 'countdown' && r.startAt) {
    const left = r.startAt - now;
    const n = left > 0 ? Math.min(3, Math.ceil(left / 1000)) : 0;
    if (n !== lastCd) { lastCd = n; $('#pj-cd').textContent = n > 0 ? String(n) : '시작!'; }
    if (left <= 0 && !P.poked.has(`s${r.roundId}`)) { P.poked.add(`s${r.roundId}`); P.poller && P.poller.poke(); }
  }
  if (P.screen === 'play' && r.endAt) {
    const left = r.endAt - now;
    const urgent = left <= 10000 && left > 0;
    ring.update(left / ((r.durationSec || 60) * 1000), String(fmtSeconds(left)), urgent);
    $('#pj-urgent').hidden = !urgent;
    if (left <= 0) { go('locked'); if (!P.poked.has(`e${r.roundId}`)) { P.poked.add(`e${r.roundId}`); setTimeout(() => P.poller && P.poller.poke(), 400); } }
  }
}, 200);

wireNetworkBanner(() => P.poller && P.poller.poke());

// ---------- boot ----------
(function boot() {
  let t = tokenFromHash();
  if (!t) { try { t = sessionStorage.getItem(SS_KEY); } catch { t = null; } }
  if (t) start(t); else showEntry('');
})();
