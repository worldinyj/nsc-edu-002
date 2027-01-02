// 콘텐츠 관리자 검토 화면 (SB-05). 서버 콘텐츠를 바꾸지 않고, 검토 의견은 이 브라우저에 임시 저장 후 파일로 내려받는다.
import { api } from './api.js';
import { h, $, render, showScreen, ROLE_LABELS, toast } from './ui.js';

const SS_AUTH = 'sb60.admin';
const DECISIONS = [
  ['', '선택 안 함'],
  ['approve', '승인 제안'],
  ['revise', '수정 필요'],
  ['hold', '보류'],
];
const HINT_LABELS = {
  title_in_definition: '정의에 이름 포함',
  similar_sibling: '비슷한 속성',
  distractor_overlap: '오답도 맞아 보임',
  near_duplicate: '거의 같은 문항',
};
const A = { token: null, report: null, onlyHints: false, draftKey: null, draft: {} };

function ssGet(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } }
function ssSet(k, v) { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }
function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }

function go(name) {
  $('#loading').hidden = true;
  $('#logout-btn').hidden = name === 'login';
  showScreen(name);
}
function showLoginError(msg) { const e = $('#login-error'); e.textContent = msg || ''; e.hidden = !msg; }

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#admin-key');
  if (!input.value) { showLoginError('콘텐츠 관리자 키를 입력해 주세요.'); input.focus(); return; }
  $('#login-btn').disabled = true; showLoginError('');
  try {
    const r = await api.post('/api/admin/login', { key: input.value });
    input.value = '';
    A.token = r.adminToken;
    ssSet(SS_AUTH, { token: A.token, expiresAt: r.expiresAt });
    await load();
  } catch (err) {
    showLoginError(err.status === 401 ? '콘텐츠 관리자 키가 맞지 않아요.' : err.message);
  } finally { $('#login-btn').disabled = false; }
});

$('#logout-btn').addEventListener('click', () => { ssSet(SS_AUTH, null); A.token = null; go('login'); });
$('#only-hints').addEventListener('click', (e) => {
  A.onlyHints = !A.onlyHints;
  e.currentTarget.setAttribute('aria-pressed', String(A.onlyHints));
  draw();
});

async function load() {
  $('#loading').hidden = false;
  try {
    A.report = await api.get('/api/admin/content', { token: A.token });
    A.draftKey = `sb60.review.${A.report.version}`;
    A.draft = lsGet(A.draftKey);
    draw();
    go('review');
  } catch (err) {
    if (err.status === 401 || err.status === 403) { ssSet(SS_AUTH, null); A.token = null; go('login'); showLoginError('로그인이 만료되었어요. 다시 로그인해 주세요.'); return; }
    toast(err.message, 'warn');
    go('login');
  }
}

const hintsFor = (id) => A.report.hints.filter((x) => x.itemId === id || x.related === id);

function decisionControl(itemId) {
  const cur = A.draft[itemId] || { decision: '', note: '' };
  const selId = `d-${itemId}`;
  const noteId = `n-${itemId}`;
  const sel = h('select', { id: selId, class: 'input', on: { change: (e) => save(itemId, { decision: e.target.value }) } },
    DECISIONS.map(([v, t]) => h('option', { value: v, selected: cur.decision === v ? true : null, text: t })));
  const note = h('input', { id: noteId, class: 'input', type: 'text', maxlength: '300', value: cur.note || '', placeholder: '의견(선택)',
    on: { change: (e) => save(itemId, { note: e.target.value }) } });
  return h('div', { class: 'grid grid-2' },
    h('div', { class: 'field' }, h('label', { for: selId, text: `${itemId} 검토 의견` }), sel),
    h('div', { class: 'field' }, h('label', { for: noteId, text: '메모' }), note));
}

function save(itemId, patch) {
  A.draft[itemId] = { ...(A.draft[itemId] || { decision: '', note: '' }), ...patch };
  lsSet(A.draftKey, A.draft);
  progress();
}

function hintTags(id) {
  return hintsFor(id).map((x) => h('span', { class: 'tag', title: x.detail, text: `${HINT_LABELS[x.kind] || x.kind}${x.related && x.related !== id ? ` · ${x.related}` : x.related ? '' : ''}` }));
}
function hintDetails(id) {
  const list = hintsFor(id);
  if (!list.length) return null;
  return h('ul', { class: 'small muted' }, list.map((x) => h('li', { text: x.itemId === id ? x.detail : `${x.itemId}: ${x.detail}` })));
}

function draw() {
  const r = A.report;
  const fv = r.frameworkVersion || {};
  render($('#version-line'), `${r.version} · 상태 ${r.status}${r.synthetic ? ' · 합성 테스트 데이터' : ''}${r.label ? ` · ${r.label}` : ''}${fv.source && fv.source.title ? ` · 출처 ${fv.source.title}` : ''}`);
  const issues = [...(r.validation.framework.issues || []), ...(r.validation.roleQuestions.issues || [])];
  render($('#validation-line'), issues.length ? `구조 검증 문제 ${issues.length}건: ${issues.slice(0, 5).map((i) => `${i.path} ${i.message}`).join(' / ')}` : '구조 검증 통과 (10원칙 · 40속성 · 직급 문항 형식)');
  render($('#deck-stats'), r.deckStats.map((d) => h('li', { class: 'tag', text: `${d.mode}${d.mode === 'attribute_rush' ? `(${d.difficulty})` : ''}: ${d.ok ? `${d.total}문항` : `오류 ${d.error}`}` })));

  const pBox = $('#principles');
  render(pBox, r.principles.map((p) => {
    const attrs = p.attributes.filter((a) => !A.onlyHints || hintsFor(a.id).length);
    if (A.onlyHints && !attrs.length) return null;
    return h('div', { class: 'card stack' },
      h('p', { class: 'eyebrow', text: `${p.number}. ${p.id} · ${p.english}` }),
      h('h2', { text: p.shortTitle || p.id }),
      h('p', { class: 'muted', text: p.title }),
      attrs.map((a) => h('div', { class: 'card card-flat stack' },
        h('div', { class: 'row row-between' }, h('h3', { text: `${a.id} ${a.title}` }), h('div', { class: 'row' }, hintTags(a.id))),
        h('p', { text: a.definition }),
        a.summary ? h('p', { class: 'small', text: `승인 요약: ${a.summary}` }) : null,
        hintDetails(a.id),
        decisionControl(a.id))));
  }));

  const qs = r.roleQuestions.filter((q) => !A.onlyHints || hintsFor(q.id).length);
  render($('#role-questions'), qs.length ? qs.map((q) => h('div', { class: 'card card-flat stack' },
    h('div', { class: 'row row-between' }, h('h3', { text: `${q.id} · ${ROLE_LABELS[q.role] || q.role}` }), h('div', { class: 'row' }, hintTags(q.id))),
    h('p', { text: q.prompt }),
    h('p', { class: 'small' }, '보기: ', q.optionPrincipleIds.map((pid) => h('span', { class: pid === q.answerPrincipleId ? 'tag tag-answer' : 'tag', text: pid === q.answerPrincipleId ? `${pid} (정답)` : pid }))),
    h('p', { class: 'small muted', text: `해설: ${q.explanation}` }),
    q.sourceRef && q.sourceRef.excerptCue ? h('p', { class: 'small muted', text: `원문 단서: ${q.sourceRef.excerptCue}` }) : null,
    hintDetails(q.id),
    decisionControl(q.id))) : h('p', { class: 'muted', text: '표시할 문항이 없어요.' }));
  progress();
}

function allItemIds() {
  const r = A.report;
  return [...r.principles.flatMap((p) => p.attributes.map((a) => a.id)), ...r.roleQuestions.map((q) => q.id)];
}

function progress() {
  const ids = allItemIds();
  const done = ids.filter((id) => A.draft[id] && A.draft[id].decision).length;
  render($('#progress-line'), `검토 의견 ${done} / ${ids.length}개 선택 · 이 브라우저에만 임시 저장돼요.`);
}

function rows() {
  return allItemIds().map((id) => ({
    itemId: id,
    decision: (A.draft[id] && A.draft[id].decision) || '',
    note: (A.draft[id] && A.draft[id].note) || '',
    autoHints: hintsFor(id).map((x) => x.kind + (x.related && x.related !== id ? `:${x.related}` : '')).join(' '),
  }));
}

function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('#export-json').addEventListener('click', () => {
  const out = { kind: 'sb60-content-review', contentVersion: A.report.version, exportedAt: new Date().toISOString(),
    note: '검토 의견일 뿐 공식 승인이 아닙니다.', items: rows() };
  download(`review-${A.report.version}.json`, 'application/json', JSON.stringify(out, null, 2));
});
$('#export-csv').addEventListener('click', () => {
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [['itemId', 'decision', 'note', 'autoHints'].join(','), ...rows().map((r) => [r.itemId, r.decision, r.note, r.autoHints].map(esc).join(','))];
  download(`review-${A.report.version}.csv`, 'text/csv;charset=utf-8', '\ufeff' + lines.join('\r\n'));
});

const saved = ssGet(SS_AUTH);
if (saved && saved.token && (!saved.expiresAt || saved.expiresAt > Date.now())) { A.token = saved.token; load(); } else go('login');
