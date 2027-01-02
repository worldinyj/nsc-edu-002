// Instructor console. Contract: docs/TRD.md §5 (TeacherSession, Settings, Results).
import { api, longPoll, serverNow, fetchBlob, health } from './api.js';
import {
  h, $, render, showScreen, announce, MODES, ROLE_LABELS, PRINCIPLE_CODES, ROUND_STATE_LABELS, modeTitle,
  fmtSeconds, pct, spacedCode, setDemoBanner, wireNetworkBanner, confirmDialog, toast, loadQr, timerRing, bar,
} from './ui.js';

const SS_AUTH = 'sb60.teacher';
const SS_SESSION = 'sb60.teacher.session';
const DEFAULT_SETTINGS = { mode: 'principle_match', durationSec: 60, difficulty: 'normal', filters: {}, showRanking: true };

const T = { token: null, expiresAt: 0, sid: null, session: null, poller: null, qrFor: null, screen: null, busy: false, urgentFor: null };

function ssGet(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } }
function ssSet(k, v) { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }

function go(name) {
  $('#loading').hidden = true;
  $('#logout-btn').hidden = name === 'login';
  if (T.screen === name) return;
  T.screen = name;
  showScreen(name);
}

const opts = (o = {}) => ({ token: T.token, ...o });

function handleAuthError(err) {
  if (err && err.isAuth) {
    ssSet(SS_AUTH, null);
    T.token = null;
    if (T.poller) T.poller.stop();
    go('login');
    showLoginError('로그인이 만료되었어요. 강사 키로 다시 로그인해 주세요.');
    return true;
  }
  return false;
}

// ---------- login ----------
function showLoginError(msg) { const e = $('#login-error'); e.textContent = msg || ''; e.hidden = !msg; }

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#teacher-key');
  const key = input.value;
  if (!key) { showLoginError('강사 키를 입력해 주세요.'); input.focus(); return; }
  const btn = $('#login-btn');
  btn.disabled = true; showLoginError('');
  try {
    const r = await api.post('/api/teacher/login', { key });
    input.value = ''; // the key is not kept anywhere
    T.token = r.teacherToken; T.expiresAt = r.expiresAt || 0;
    ssSet(SS_AUTH, { token: T.token, expiresAt: T.expiresAt });
    afterLogin();
  } catch (err) {
    showLoginError(err.status === 401 || err.status === 403 ? '강사 키가 맞지 않아요.' : err.message);
  } finally { btn.disabled = false; }
});

$('#logout-btn').addEventListener('click', () => {
  ssSet(SS_AUTH, null); ssSet(SS_SESSION, null);
  T.token = null; T.sid = null; T.session = null;
  if (T.poller) T.poller.stop();
  go('login');
});

function afterLogin() {
  const sid = ssGet(SS_SESSION);
  if (sid) { T.sid = sid; startPolling(); return; }
  renderSettingsFields($('#setup-fields'), 'setup', DEFAULT_SETTINGS, true);
  go('setup');
}

// ---------- settings form ----------
function renderSettingsFields(host, prefix, s, withGames) {
  const settings = { ...DEFAULT_SETTINGS, ...s, filters: { ...(s && s.filters) } };
  const id = (x) => `${prefix}-${x}`;
  const games = h('fieldset', { class: 'stack' },
    h('legend', { class: 'legend', text: '게임' }),
    h('div', { class: 'grid grid-3' }, Object.entries(MODES).map(([key, m]) => h('label', { class: 'card game-card stack', for: id(`mode-${key}`) },
      h('input', { type: 'radio', name: id('mode'), id: id(`mode-${key}`), value: key, checked: settings.mode === key }),
      h('span', { class: 'eyebrow', text: `${m.no} · ${m.en}` }),
      h('span', { class: 'entry-title', text: m.title }),
      h('span', { class: 'small', text: m.purpose }),
      h('span', { class: 'small muted', text: `예상 시간: ${m.expected}` }),
      h('span', { class: 'picked small', text: '✓ 선택됨' })))));

  const dur = h('input', { id: id('dur'), class: 'input num', type: 'number', min: '15', max: '300', step: '5', value: String(settings.durationSec), inputmode: 'numeric', 'aria-describedby': id('dur-hint') });
  const chips = h('div', { class: 'row' }, [30, 60, 90, 120].map((n) => h('button', {
    type: 'button', class: 'btn-chip', 'aria-pressed': String(settings.durationSec === n), text: `${n}초`,
    on: { click: (e) => { dur.value = String(n); for (const c of e.currentTarget.parentElement.children) c.setAttribute('aria-pressed', String(c === e.currentTarget)); } },
  })));
  dur.addEventListener('input', () => { for (const c of chips.children) c.setAttribute('aria-pressed', String(c.textContent === `${dur.value}초`)); });
  const duration = h('div', { class: 'field' },
    h('label', { for: id('dur'), text: '제한시간(초)' }), chips, dur,
    h('p', { id: id('dur-hint'), class: 'field-hint', text: '기본 60초, 15~300초. 같은 라운드는 모두 같은 시간이에요.' }));

  const diff = h('fieldset', { class: 'stack' },
    h('legend', { class: 'legend', text: '난이도' }),
    h('div', { class: 'row' },
      ['easy', 'normal'].map((v) => h('label', { class: 'check', for: id(`diff-${v}`) },
        h('input', { type: 'radio', name: id('diff'), id: id(`diff-${v}`), value: v, checked: settings.difficulty === v }),
        h('span', { text: v === 'easy' ? '쉬움' : '보통' })))),
    h('p', { class: 'field-hint', text: '쉬움: 서로 다른 원칙의 보기. 보통: 같은 원칙 안의 비슷한 보기를 섞어요(키워드 러시).' }));

  const pset = new Set(settings.filters.principleIds || []);
  const principles = h('fieldset', { class: 'stack' },
    h('legend', { class: 'legend', text: '원칙 필터 (선택 안 하면 전체)' }),
    h('div', { class: 'choice-grid' }, PRINCIPLE_CODES.map((c) => h('label', { class: 'check', for: id(`p-${c}`) },
      h('input', { type: 'checkbox', id: id(`p-${c}`), name: id('p'), value: c, checked: pset.has(c) }),
      h('span', { class: 'num', text: c })))));

  const rset = new Set(settings.filters.roles || []);
  const roles = h('fieldset', { class: 'stack' },
    h('legend', { class: 'legend', text: '직급 필터 (직급 행동 디코더 · 선택 안 하면 전체)' }),
    h('div', { class: 'choice-grid' }, Object.entries(ROLE_LABELS).map(([v, label]) => h('label', { class: 'check', for: id(`r-${v}`) },
      h('input', { type: 'checkbox', id: id(`r-${v}`), name: id('r'), value: v, checked: rset.has(v) }),
      h('span', { text: label })))));

  const ranking = h('label', { class: 'check', for: id('rank') },
    h('input', { type: 'checkbox', id: id('rank'), checked: settings.showRanking !== false }),
    h('span', {}, '결과 화면에 공동 1위 별명 공개', h('span', { class: 'muted small', text: ' (본인이 표시에 동의한 별명만 · 하위권은 공개하지 않아요)' })));

  render(host, h('div', { class: 'stack-lg' },
    withGames ? games : h('div', {}, games),
    h('div', { class: 'grid grid-2' }, duration, diff),
    principles, roles, ranking,
    settings.minGroupSize ? h('p', { class: 'small muted', text: `참가자가 ${settings.minGroupSize}명 미만이면 통계는 숨기고 해설만 보여요(기관 정책).` }) : null));
}

function readSettings(prefix) {
  const get = (sel) => document.querySelector(sel);
  const mode = (get(`input[name="${prefix}-mode"]:checked`) || {}).value || DEFAULT_SETTINGS.mode;
  const durationSec = Number(get(`#${prefix}-dur`).value);
  if (!Number.isInteger(durationSec) || durationSec < 15 || durationSec > 300) return { error: '제한시간은 15~300초 사이 정수로 넣어 주세요.' };
  const difficulty = (get(`input[name="${prefix}-diff"]:checked`) || {}).value || 'normal';
  const principleIds = [...document.querySelectorAll(`input[name="${prefix}-p"]:checked`)].map((x) => x.value);
  const roles = [...document.querySelectorAll(`input[name="${prefix}-r"]:checked`)].map((x) => x.value);
  const filters = {};
  if (principleIds.length) filters.principleIds = principleIds;
  if (roles.length) filters.roles = roles;
  return { settings: { mode, durationSec, difficulty, filters, showRanking: get(`#${prefix}-rank`).checked } };
}

$('#setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = readSettings('setup');
  const err = $('#setup-error');
  if (r.error) { err.textContent = r.error; err.hidden = false; return; }
  err.hidden = true;
  const btn = $('#create-btn'); btn.disabled = true;
  try {
    const s = await api.post('/api/sessions', { settings: r.settings }, opts());
    T.sid = s.sessionId; ssSet(SS_SESSION, T.sid);
    applySession(s);
    startPolling();
  } catch (ex) {
    if (!handleAuthError(ex)) { err.textContent = ex.message; err.hidden = false; }
  } finally { btn.disabled = false; }
});

$('#next-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = readSettings('next');
  const err = $('#next-error');
  if (r.error) { err.textContent = r.error; err.hidden = false; return; }
  err.hidden = true;
  try {
    const s = await api.patch(`/api/sessions/${T.sid}/settings`, r.settings, opts());
    applySession(s);
    toast('저장했어요. 다음 라운드부터 적용돼요.');
  } catch (ex) { if (!handleAuthError(ex)) { err.textContent = ex.message; err.hidden = false; } }
});

// ---------- polling ----------
function startPolling() {
  if (T.poller) T.poller.stop();
  T.poller = longPoll({
    url: (q) => `/api/sessions/${encodeURIComponent(T.sid)}${q ? `?${q}` : ''}`,
    token: () => T.token,
    onData: applySession,
    onFatal: (err) => {
      if (handleAuthError(err)) return;
      ssSet(SS_SESSION, null); T.sid = null;
      toast('수업을 찾지 못했어요. 새 수업을 열어 주세요.', 'warn');
      renderSettingsFields($('#setup-fields'), 'setup', DEFAULT_SETTINGS, true);
      go('setup');
    },
  });
}

let settingsRenderedFor = null;
function applySession(s) {
  if (!s || !s.sessionId) return;
  const prev = T.session;
  T.session = s;
  setDemoBanner(s.demoLabel || (s.round && s.round.contentLabel));
  if (s.state === 'ENDED') { if (T.poller) T.poller.stop(); ssSet(SS_SESSION, null); go('ended'); return; }
  go('console');

  // join panel
  $('#join-code').textContent = spacedCode(s.joinCode);
  $('#join-code').setAttribute('aria-label', `입장 코드 ${s.joinCode.split('').join(' ')}`);
  $('#join-url').textContent = s.joinUrl || '';
  $('#player-count').textContent = String(s.playerCount ?? 0);
  $('#projector-token').textContent = s.projectorToken || '';
  if (s.projectorUrl) $('#projector-link').href = s.projectorUrl;
  if (T.qrFor !== s.sessionId) { T.qrFor = s.sessionId; loadQr($('#qr-box'), s.sessionId, T.token, `참가용 QR 코드. 코드 ${s.joinCode}`); }

  // practice
  $('#practice-on').checked = !!(s.practice && s.practice.on);

  // next-round settings form (render once per session, then keep user edits)
  if (settingsRenderedFor !== s.sessionId) {
    settingsRenderedFor = s.sessionId;
    renderSettingsFields($('#next-fields'), 'next', s.nextRoundSettings || s.settings, false);
  }

  renderRound(s);
  renderResults(s);
  renderHistory(s);
  if (prev && prev.playerCount !== s.playerCount && s.round && ['LOBBY', 'DRAFT'].includes(s.round.state)) announce(`참가 ${s.playerCount}명`);
}

// ---------- round ----------
const tRing = timerRing();
$('#t-ring').append(tRing.el);

function roundActive(r) { return r && ['DRAFT', 'LOBBY', 'COUNTDOWN', 'PLAYING', 'LOCKED'].includes(r.state); }

function renderRound(s) {
  const r = s.round;
  const stateLabel = r ? ROUND_STATE_LABELS[r.state] || r.state : '라운드 없음';
  $('#round-state').textContent = stateLabel;
  const next = s.nextRoundSettings || s.settings || {};
  const nextLabel = `다음 라운드: ${modeTitle(next.mode)} · ${next.durationSec || 60}초`;
  // 결과 공개·취소 뒤에는 "다음 라운드 시작" 버튼이 무엇을 시작하는지 바로 보이게 함께 표시
  $('#round-mode').textContent = r
    ? `${modeTitle(r.mode)} · ${r.durationSec}초 · ${r.total}문항${r.cancelled && r.cancelled.reason ? ` · 취소 사유: ${r.cancelled.reason}` : ''}${['RESULTS', 'CANCELLED'].includes(r.state) ? ` → ${nextLabel}` : ''}`
    : nextLabel;
  $('#timer-row').hidden = !(r && (r.state === 'COUNTDOWN' || r.state === 'PLAYING'));

  const live = s.live || {};
  render($('#live-grid'),
    statBox(s.playerCount ?? 0, '참가'),
    statBox(live.answeredPlayers ?? 0, '응답 시작'),
    statBox(live.finishedPlayers ?? 0, '모두 풂'));

  const acts = [];
  const btn = (text, cls, fn, extra = {}) => h('button', { type: 'button', class: `btn ${cls}`, text, on: { click: () => run(fn) }, ...extra });
  if (!r || r.state === 'RESULTS' || r.state === 'CANCELLED') {
    acts.push(btn(r ? '다음 라운드 시작 (3초 카운트다운)' : '라운드 시작 (3초 카운트다운)', 'btn-primary btn-lg', createAndStart));
    acts.push(btn('대기실만 열기', 'btn-secondary', createRound));
  } else if (r.state === 'DRAFT' || r.state === 'LOBBY') {
    acts.push(btn('시작 (3초 카운트다운)', 'btn-primary btn-lg', () => startRound(r.roundId)));
    acts.push(btn('라운드 취소', 'btn-ghost', () => cancelRound(r.roundId)));
  } else if (r.state === 'COUNTDOWN' || r.state === 'PLAYING') {
    acts.push(btn('지금 마감', 'btn-secondary', () => closeRound(r.roundId)));
    acts.push(btn('라운드 취소', 'btn-ghost', () => cancelRound(r.roundId)));
  } else if (r.state === 'LOCKED') {
    acts.push(btn('결과 공개 (프로젝터·참가자)', 'btn-primary btn-lg', () => post(`/api/sessions/${T.sid}/rounds/${r.roundId}/reveal`)));
    acts.push(btn('라운드 취소', 'btn-ghost', () => cancelRound(r.roundId)));
  }
  render($('#round-actions'), acts);
  $('#talk-tip').textContent = talkTip(s);
}

function talkTip(s) {
  const r = s.round;
  const code = spacedCode(s.joinCode);
  if (!r || r.state === 'DRAFT' || r.state === 'LOBBY') return `진행 멘트 예: "화면의 QR을 찍거나 코드 ${code}를 넣어 주세요. 실명은 필요 없고, 별명 표시는 선택이에요. 점수는 기억 게임일 뿐 평가와 관계없어요."`;
  if (r.state === 'COUNTDOWN' || r.state === 'PLAYING') return '진행 멘트 예: "정답은 끝나고 함께 봐요. 모르는 문제는 건너뛰어도 괜찮아요."';
  if (r.state === 'LOCKED') return '결과를 공개하기 전에 "가장 헷갈렸던 문제가 뭐였나요?" 하고 먼저 물어보면 해설에 집중하기 좋아요.';
  if (r.state === 'RESULTS') return '진행 멘트 예: "많이 헷갈린 문항을 같이 읽어 볼까요? 왜 그 원칙인지 한 분이 설명해 주세요." 실제 업무는 빠르기보다 충분한 검토가 중요하다는 점도 짚어 주세요.';
  if (r.state === 'CANCELLED') return '취소한 라운드의 점수는 버려져요. 필요하면 같은 설정으로 다시 시작하세요.';
  return '';
}

function statBox(n, label) { return h('div', { class: 'stat' }, h('span', { class: 'stat-num num', text: String(n) }), h('span', { class: 'stat-label', text: label })); }

async function run(fn) {
  if (T.busy) return;
  T.busy = true;
  for (const b of document.querySelectorAll('#round-actions button')) b.disabled = true;
  try { await fn(); } catch (err) {
    if (!handleAuthError(err)) { toast(err.message, 'warn'); if (T.poller) T.poller.poke(); }
  } finally {
    T.busy = false;
    for (const b of document.querySelectorAll('#round-actions button')) b.disabled = false;
  }
}

async function post(path, body = {}) {
  const s = await api.post(path, body, opts());
  if (s && s.sessionId) applySession(s); else if (T.poller) T.poller.poke();
  return s;
}
async function createRound() { return post(`/api/sessions/${T.sid}/rounds`); }
async function startRound(rid) { return post(`/api/sessions/${T.sid}/rounds/${rid}/start`); }
async function createAndStart() {
  const s = await createRound();
  const rid = s && s.round && s.round.roundId;
  if (!rid) throw new Error('라운드를 만들지 못했어요. 다시 시도해 주세요.');
  await startRound(rid);
}
async function closeRound(rid) {
  const { ok } = await confirmDialog({ title: '지금 마감할까요?', body: '남은 시간과 관계없이 답변을 닫고 집계해요. 마감 뒤 도착한 답은 반영되지 않아요.', confirmText: '지금 마감' });
  if (ok) await post(`/api/sessions/${T.sid}/rounds/${rid}/close`);
}
async function cancelRound(rid) {
  const { ok, value } = await confirmDialog({
    title: '이 라운드를 취소할까요?', body: '취소하면 이번 라운드 결과는 버려지고 참가자 화면에 사유가 보여요.',
    confirmText: '라운드 취소', cancelText: '돌아가기', danger: true,
    input: { label: '취소 사유 (참가자에게 보여요)', required: true, maxLength: 120 },
  });
  if (ok) await post(`/api/sessions/${T.sid}/rounds/${rid}/cancel`, { reason: value });
}

// ---------- results (teacher preview + revealed) ----------
function renderResults(s) {
  const card = $('#results-card');
  const res = s.results;
  if (!res || !s.round || res.roundId !== s.round.roundId) { card.hidden = true; return; }
  card.hidden = false;
  const revealed = s.round.state === 'RESULTS';
  $('#results-flag').textContent = revealed ? '공개됨' : '미리보기 · 아직 비공개';
  const cw = res.coWinners || { aliases: [], hiddenCount: 0, none: true };
  const winners = cw.none
    ? h('p', { class: 'entry-title', text: '이번 라운드 승자 없음' })
    : h('div', { class: 'stack' },
      h('p', { class: 'entry-title', text: `${(cw.aliases.length + cw.hiddenCount) > 1 ? '공동 1위' : '1위'} · ${res.topScore}문항 정답` }),
      cw.aliases.length ? h('div', { class: 'row' }, cw.aliases.map((a) => h('span', { class: 'tag tag-mine', text: a }))) : null,
      cw.hiddenCount ? h('p', { class: 'small muted', text: `비공개 참가자 ${cw.hiddenCount}명` }) : null);
  const parts = [
    h('p', { class: 'small', text: `참가 ${res.participants}명 · 답을 낸 사람 ${res.submittedPlayers}명` }),
    h('div', { class: 'card card-gold card-flat stack' }, winners),
  ];
  if (res.suppressed) parts.push(h('p', { class: 'note', text: `소규모 그룹(${(s.settings && s.settings.minGroupSize) || 5}명 미만)이라 통계를 숨겼어요. 해설만 함께 봐요.` }));
  if (!res.suppressed && res.distribution) {
    const max = Math.max(1, ...res.distribution.map((d) => d.count));
    parts.push(h('div', { class: 'stack' }, h('h3', { text: '점수 분포' }),
      res.distribution.map((d) => h('div', { class: 'prin-row' },
        h('span', { class: 'small', text: `${d.score}점` }), h('span', { class: 'small num', text: `${d.count}명` }), bar(d.count / max)))));
  }
  if (!res.suppressed && res.byPrinciple) {
    parts.push(h('div', { class: 'stack' }, h('h3', { text: '원칙별 정답률' }),
      res.byPrinciple.map((p) => h('div', { class: 'prin-row' },
        h('span', { class: 'small' }, h('strong', { text: p.shortTitle || p.principleId }), ` (${p.principleId})`),
        h('span', { class: 'small num', text: `${pct(p.rate)} · 정답 ${p.correct}/응답 ${p.answered} · 미응답 ${p.unanswered}` }),
        bar(p.rate || 0)))));
  }
  if (!res.suppressed && res.confusing && res.confusing.length) {
    parts.push(h('div', { class: 'stack' }, h('h3', { text: '많이 헷갈린 문항' }),
      res.confusing.map((c, i) => h('div', { class: 'review-item stack' },
        h('p', {}, h('strong', { text: `${i + 1}. ` }), c.prompt),
        h('p', { class: 'small' }, h('span', { class: 'tag tag-answer', text: `정답: ${c.correctLabel}` }), ` 오답률 ${pct(c.wrongRate)} (응답 ${c.answered})`)))));
  }
  if (res.explanations && res.explanations.length) {
    parts.push(h('details', { class: 'more' }, h('summary', { text: `전체 해설 ${res.explanations.length}개` }),
      h('div', { class: 'stack' }, res.explanations.map((x) => h('div', { class: 'review-item stack' },
        h('p', { text: x.prompt }), h('span', { class: 'tag tag-answer', text: `정답: ${x.correctLabel}` }), h('p', { class: 'small', text: x.explanation }))))));
  }
  render($('#results-body'), parts);
}

function renderHistory(s) {
  const list = s.history || [];
  render($('#history'), list.length
    ? list.map((x, i) => h('li', {}, h('span', { text: `${i + 1}. ${modeTitle(x.mode)}` }), h('span', { class: 'muted', text: ROUND_STATE_LABELS[x.state] || x.state })))
    : h('li', {}, h('span', { class: 'muted', text: '아직 진행한 라운드가 없어요.' })));
}

// ---------- other controls ----------
$('#practice-on').addEventListener('change', async (e) => {
  const on = e.target.checked;
  try { await post(`/api/sessions/${T.sid}/practice`, { on }); } catch (err) {
    e.target.checked = !on;
    if (!handleAuthError(err)) toast(err.message, 'warn');
  }
});

async function copy(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); } catch { toast('복사하지 못했어요. 직접 선택해 복사해 주세요.', 'warn'); }
}
$('#copy-join').addEventListener('click', () => T.session && copy(T.session.joinUrl, '참가 주소를 복사했어요.'));
$('#copy-projector').addEventListener('click', () => T.session && copy(T.session.projectorToken, '프로젝터 코드를 복사했어요.'));

async function downloadCsv(sid) {
  try {
    const blob = await fetchBlob(`/api/sessions/${encodeURIComponent(sid)}/export.csv`, T.token);
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `safety-blitz-60-${sid}.csv`, class: 'sr-only', text: 'CSV' });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (err) { if (!handleAuthError(err)) toast(err.message, 'warn'); }
}
let lastSid = null;
$('#csv-btn').addEventListener('click', () => { lastSid = T.sid; downloadCsv(T.sid); });
$('#ended-csv').addEventListener('click', () => { const sid = (T.session && T.session.sessionId) || lastSid; if (sid) downloadCsv(sid); });

$('#end-btn').addEventListener('click', async () => {
  const { ok } = await confirmDialog({
    title: '수업을 끝낼까요?', body: '참가자·프로젝터 연결이 모두 닫히고 되돌릴 수 없어요. 필요하면 먼저 CSV를 내려받으세요.',
    confirmText: '수업 끝내기', cancelText: '계속 진행', danger: true,
  });
  if (!ok) return;
  try { await post(`/api/sessions/${T.sid}/end`); } catch (err) { if (!handleAuthError(err)) toast(err.message, 'warn'); }
});

$('#new-session').addEventListener('click', () => {
  T.sid = null; T.session = null; T.qrFor = null; settingsRenderedFor = null;
  renderSettingsFields($('#setup-fields'), 'setup', DEFAULT_SETTINGS, true);
  go('setup');
});

// ---------- ticker ----------
setInterval(() => {
  const r = T.session && T.session.round;
  if (!r || T.screen !== 'console') return;
  const now = serverNow();
  if (r.state === 'COUNTDOWN' && r.startAt) {
    const left = r.startAt - now;
    tRing.update(1, left > 0 ? String(fmtSeconds(left)) : '0', false);
    if (left <= 0 && T.poller && T.urgentFor !== `start-${r.roundId}`) { T.urgentFor = `start-${r.roundId}`; T.poller.poke(); }
  } else if (r.state === 'PLAYING' && r.endAt) {
    const left = r.endAt - now;
    const urgent = left <= 10000 && left > 0;
    tRing.update(left / (r.durationSec * 1000), String(fmtSeconds(left)), urgent);
    $('#t-urgent').hidden = !urgent;
    if (left <= -300 && T.poller && T.urgentFor !== `end-${r.roundId}`) { T.urgentFor = `end-${r.roundId}`; T.poller.poke(); }
  }
}, 250);

wireNetworkBanner(() => T.poller && T.poller.poke());

// ---------- boot ----------
(function boot() {
  health().then((hh) => { if (hh) setDemoBanner(hh.contentLabel); });
  const auth = ssGet(SS_AUTH);
  if (auth && auth.token && (!auth.expiresAt || auth.expiresAt > Date.now())) {
    T.token = auth.token; T.expiresAt = auth.expiresAt;
    afterLogin();
  } else {
    ssSet(SS_AUTH, null);
    go('login');
    $('#teacher-key').focus();
  }
})();
