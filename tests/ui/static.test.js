// Static UI checks for public/ (no browser available). Run: node --test tests/ui/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = join(ROOT, 'public');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}
const files = walk(PUB);
const rel = (p) => relative(ROOT, p);
const read = (p) => readFileSync(p, 'utf8');
const htmlFiles = files.filter((f) => extname(f) === '.html');
const jsFiles = files.filter((f) => extname(f) === '.js');
const cssPath = join(PUB, 'assets', 'app.css');
const css = read(cssPath);

test('expected pages exist', () => {
  for (const name of ['index.html', 'teacher.html', 'play.html', 'projector.html', 'practice.html', 'assets/app.css', 'js/api.js', 'js/ui.js']) {
    assert.ok(existsSync(join(PUB, name)), `missing public/${name}`);
  }
});

for (const f of htmlFiles) {
  const src = read(f);
  const staticOnly = rel(f).endsWith('404.html'); // 스크립트 없는 안내 페이지
  test(`${rel(f)}: lang, viewport, title, live region`, () => {
    assert.match(src, /<html[^>]*\blang="ko"/, 'html lang="ko"');
    assert.match(src, /<meta[^>]+name="viewport"[^>]+width=device-width/, 'viewport meta');
    assert.match(src, /<meta charset="utf-8">/i, 'charset');
    assert.match(src, /<title>[^<]+<\/title>/, 'title');
    if (!staticOnly) assert.match(src, /id="sr-live"[^>]*aria-live="polite"|aria-live="polite"[^>]*id="sr-live"/, 'screen-reader live region');
    assert.match(src, /<main\b/, 'main landmark');
  });

  test(`${rel(f)}: CSP-safe (no inline script/style, no on* handlers, no style=)`, () => {
    const scripts = [...src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(staticOnly ? scripts.length === 0 : scripts.length >= 1, staticOnly ? 'static page has no script' : 'has a module script');
    for (const [, attrs, body] of scripts) {
      assert.match(attrs, /\bsrc="\/[^"]+\.js"/, 'script must use src to a local file');
      assert.equal(body.trim(), '', 'script body must be empty');
    }
    assert.doesNotMatch(src, /<style\b/i, 'no <style> blocks');
    const tags = [...src.matchAll(/<[a-zA-Z][^>]*>/g)].map((m) => m[0]);
    for (const t of tags) {
      assert.doesNotMatch(t, /\son[a-z]+\s*=/i, `inline handler in ${t}`);
      assert.doesNotMatch(t, /\sstyle\s*=/i, `style attribute in ${t}`);
    }
    assert.doesNotMatch(src, /javascript:/i);
  });

  test(`${rel(f)}: local assets exist and nothing external is loaded`, () => {
    const refs = [...src.matchAll(/\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    for (const r of refs) {
      if (r.startsWith('#')) continue;
      assert.doesNotMatch(r, /^(https?:)?\/\//, `external resource ${r}`);
      if (r === '/') continue;
      const path = r.split(/[?#]/)[0];
      assert.ok(path.startsWith('/'), `use root-relative paths: ${r}`);
      assert.ok(existsSync(join(PUB, path)), `${rel(f)} references missing ${r}`);
    }
  });
}

test('every button-like element has at least 44px tap height in markup classes', () => {
  for (const f of htmlFiles) {
    for (const m of read(f).matchAll(/<button\b([^>]*)>/g)) {
      assert.match(m[1], /class="[^"]*\b(btn|opt|linklike|btn-chip)\b/, `${rel(f)}: button without a sized class: ${m[0]}`);
    }
  }
});

test('JS: syntax (node --check), relative imports exist, no inline-style writes', () => {
  for (const f of jsFiles) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    const src = read(f);
    for (const m of src.matchAll(/(?:^|\n)\s*import\s[^'"]*['"]([^'"]+)['"]/g)) {
      assert.ok(m[1].startsWith('./'), `${rel(f)}: only local relative imports (${m[1]})`);
      assert.ok(existsSync(join(dirname(f), m[1])), `${rel(f)}: missing import ${m[1]}`);
    }
    assert.doesNotMatch(src, /setAttribute\(\s*['"]style['"]/, `${rel(f)}: setAttribute('style') is blocked by CSP`);
    assert.doesNotMatch(src, /\.innerHTML\s*=/, `${rel(f)}: avoid innerHTML`);
    assert.doesNotMatch(src, /window\.confirm|\bconfirm\(|\balert\(/, `${rel(f)}: use the in-page dialog`);
    assert.doesNotMatch(src, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/, `${rel(f)}: no external URLs`);
  }
});

test('JS: element ids used by each page script exist in its HTML', () => {
  const pages = ['index', 'teacher', 'play', 'projector', 'practice'];
  const shared = ['demo-banner', 'net-banner', 'sr-live'];
  for (const p of pages) {
    const html = read(join(PUB, `${p}.html`));
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    const js = read(join(PUB, 'js', `${p}.js`));
    const used = new Set([
      ...[...js.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1]),
      ...[...js.matchAll(/getElementById\('([\w-]+)'\)/g)].map((m) => m[1]),
    ]);
    const created = new Set([...js.matchAll(/\bid:\s*'([\w-]+)'/g)].map((m) => m[1]));
    for (const id of used) assert.ok(ids.has(id) || created.has(id), `${p}.js uses #${id}, missing in ${p}.html`);
    for (const id of shared) if (id !== 'net-banner' || /wireNetworkBanner/.test(js)) assert.ok(ids.has(id), `${p}.html should have #${id}`);
  }
});

test('CSS: reduced motion, focus-visible, word-break for Korean, no external resources', () => {
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*{[^}]*animation:\s*none/);
  assert.match(css, /:focus-visible\s*{[^}]*outline:\s*3px/);
  assert.match(css, /word-break:\s*keep-all/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(css, /@import|url\(\s*['"]?(https?:)?\/\//, 'no external fonts or images');
  assert.doesNotMatch(css, /@font-face/, 'no web fonts (system stack only)');
  assert.match(css, /--font:\s*"Pretendard"[^;]*"Apple SD Gothic Neo"[^;]*"Malgun Gothic"[^;]*system-ui/);
  assert.match(css, /--radius:\s*20px/);
  assert.match(css, /@media \(max-width: 360px\)/, 'small phone rules (320px)');
  assert.match(css, /orientation:\s*landscape/, 'landscape phone rules');
});

// ---------- contrast ----------
function tokens() {
  const root = css.match(/:root\s*{([\s\S]*?)}/)[1];
  const map = new Map();
  for (const m of root.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\s*;/g)) map.set(m[1], m[2]);
  return map;
}
function lum(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

test('contrast helper matches known WCAG values', () => {
  assert.ok(Math.abs(contrast('#000000', '#FFFFFF') - 21) < 0.01);
  assert.ok(contrast('#14B8A6', '#FFFFFF') < 4.5, 'teal accent is not a text colour on white');
});

test('documented text/background token pairs meet WCAG 4.5:1', () => {
  const t = tokens();
  const pairs = [...css.matchAll(/contrast:\s*(--[\w-]+)\s*\/\s*(--[\w-]+)/g)].map((m) => [m[1], m[2]]);
  assert.ok(pairs.length >= 15, 'documented pairs present');
  for (const [fg, bg] of pairs) {
    assert.ok(t.has(fg) && t.has(bg), `unknown token in pair ${fg} / ${bg}`);
    const r = contrast(t.get(fg), t.get(bg));
    assert.ok(r >= 4.5, `${fg} ${t.get(fg)} on ${bg} ${t.get(bg)} = ${r.toFixed(2)}:1`);
  }
  const nontext = [...css.matchAll(/nontext:\s*(--[\w-]+)\s*\/\s*(--[\w-]+)/g)].map((m) => [m[1], m[2]]);
  assert.ok(nontext.length >= 3, 'non-text pairs documented');
  for (const [fg, bg] of nontext) {
    const r = contrast(t.get(fg), t.get(bg));
    assert.ok(r >= 3, `non-text ${fg} on ${bg} = ${r.toFixed(2)}:1 (< 3:1)`);
  }
  // brief-mandated palette values
  assert.equal(t.get('--navy').toUpperCase(), '#0F172A');
  assert.equal(t.get('--teal').toUpperCase(), '#14B8A6');
  assert.equal(t.get('--blue').toUpperCase(), '#2563EB');
  assert.equal(t.get('--ink').toUpperCase(), '#14263D');
});

test('DESIGN.md contrast table matches app.css tokens', () => {
  const doc = join(ROOT, 'docs', 'DESIGN.md');
  assert.ok(existsSync(doc), 'docs/DESIGN.md exists');
  const md = read(doc);
  const t = tokens();
  const rows = [...md.matchAll(/\|\s*`(--[\w-]+)`\s*\|\s*`(--[\w-]+)`\s*\|\s*([\d.]+):1/g)];
  assert.ok(rows.length >= 10, 'contrast table rows');
  for (const [, fg, bg, ratio] of rows) {
    const r = contrast(t.get(fg), t.get(bg));
    assert.ok(Math.abs(r - Number(ratio)) < 0.06, `DESIGN.md ${fg}/${bg} says ${ratio}, computed ${r.toFixed(2)}`);
  }
});

// ---------- tap targets ----------
function cssRules(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const re = /([^{}@]+){([^{}]*)}/g;
  let m;
  while ((m = re.exec(clean))) rules.push({ selectors: m[1].trim().split(',').map((s) => s.trim()), body: m[2] });
  return rules;
}
function px(value, t) {
  const v = value.trim();
  const mVar = v.match(/^var\((--[\w-]+)\)$/);
  if (mVar) return px(css.match(new RegExp(`${mVar[1]}:\\s*([^;]+);`))[1], t);
  const mPx = v.match(/^([\d.]+)px$/);
  return mPx ? Number(mPx[1]) : NaN;
}

test('buttons and options have min-height >= 44px', () => {
  const rules = cssRules(css);
  const mustHave = ['.btn', '.opt', '.btn-chip', '.linklike', '.check', '.input'];
  for (const sel of mustHave) {
    const r = rules.find((x) => x.selectors.includes(sel) && /min-height/.test(x.body));
    assert.ok(r, `${sel} declares min-height`);
  }
  for (const r of rules) {
    if (!r.selectors.some((s) => /(^|[\s>])(\.btn[\w-]*|\.opt|\.linklike|\.check|button)(\b|$)/.test(s))) continue;
    const mh = r.body.match(/min-height:\s*([^;]+);/);
    if (!mh) continue;
    const v = px(mh[1]);
    assert.ok(v >= 44, `${r.selectors.join(', ')} min-height ${mh[1]} < 44px`);
  }
});

// ---------- no answers / private content in public ----------
test('public files contain no answer keys, explanation data or private content paths', () => {
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /content\/private/, `${rel(f)} mentions content/private`);
    assert.doesNotMatch(src, /["']explanation["']\s*:\s*["'][^"']/, `${rel(f)} embeds explanation text`);
    assert.ok(!src.includes('answerOptionId'), `${rel(f)} contains answerOptionId`);
    // admin.js(콘텐츠 관리자 전용, 인증된 /api/admin/content를 읽음)는 필드 이름만 참조할 수 있다. 데이터 자체는 어떤 파일에도 없어야 한다.
    if (rel(f) !== 'public/js/admin.js') assert.doesNotMatch(src, /answerPrincipleId|optionPrincipleIds|sourceRef/, `${rel(f)} contains server-only content fields`);
  }
  const jsons = files.filter((f) => extname(f) === '.json');
  for (const f of jsons) assert.doesNotMatch(read(f), /answer|explanation/i, `${rel(f)} static JSON with answers`);
});

test('play.js never shows correctness during play and resends the same idempotency key', () => {
  const play = read(join(PUB, 'js', 'play.js'));
  assert.match(play, /제출됨 · 서버 확인/);
  assert.match(play, /newIdempotencyKey\(\)/);
  const handleAck = play.slice(play.indexOf('function handleAck'), play.indexOf('// keyboard shortcuts'));
  assert.doesNotMatch(handleAck, /정답|오답|correct/i, 'ack handling must not mention correctness');
  const send = play.slice(play.indexOf('async function sendPending'), play.indexOf('function clearPending'));
  assert.doesNotMatch(send, /newIdempotencyKey/, 'retries must reuse the original key');
  assert.match(send, /idempotencyKey: p\.idempotencyKey/);
});

test('admin page reads content only from the authenticated admin API and keeps no key', () => {
  const admin = read(join(PUB, 'js', 'admin.js'));
  assert.match(admin, /\/api\/admin\/content/);
  assert.match(admin, /input\.value = ''/, 'admin key is cleared after login');
  assert.doesNotMatch(admin, /localStorage\.setItem\([^)]*token/i, 'admin token is not kept in localStorage');
});

test('teacher key is not persisted; tokens use session/local storage as specified', () => {
  const teacher = read(join(PUB, 'js', 'teacher.js'));
  assert.doesNotMatch(teacher, /localStorage/, 'teacher uses sessionStorage only');
  assert.doesNotMatch(teacher, /setItem\([^)]*key\b/i);
  assert.match(teacher, /input\.value = ''/);
  const play = read(join(PUB, 'js', 'play.js'));
  assert.match(play, /'sb60\.player\.'/);
  const proj = read(join(PUB, 'js', 'projector.js'));
  assert.match(proj, /history\.replaceState/);
});

test('copy guidelines: learning note present, no haste-reward or fear wording', () => {
  const all = [...htmlFiles, ...jsFiles].map(read).join('\n');
  assert.match(all, /안전문화 수준이나 업무·인사 평가와 관계없어요/);
  assert.match(all, /이번 라운드 승자 없음/);
  assert.match(all, /소규모 그룹이라 통계를 숨겼어요/);
  for (const bad of ['빠를수록', '스피드 보너스', '콤보', '폭발', '사이렌', '경보', '안전 등급', '인사 평가에 반영']) {
    assert.ok(!all.includes(bad), `forbidden wording: ${bad}`);
  }
});

test('navy pages keep dark muted text inside white cards (contrast) and use /api/health', () => {
  assert.match(css, /\.theme-navy \.card:not\(\.card-navy\) \.muted[^{]*\{\s*color:\s*var\(--ink-muted\)/, 'muted text in cards on navy pages must use --ink-muted');
  const apiJs = read(join(PUB, 'js', 'api.js'));
  assert.match(apiJs, /'\/api\/health'/, 'browser health check must use /api/health (Cloud Run intercepts /healthz)');
  for (const f of files) assert.doesNotMatch(read(f), /fetch\(['"]\/healthz|get\(['"]\/healthz/, `${rel(f)} calls /healthz`);
});

test('ghost buttons inside white cards on navy pages use dark text (skip button was invisible)', () => {
  assert.match(css, /\.theme-navy \.q-card \.btn-ghost[^{]*\{\s*color:\s*var\(--ink\)/);
});

test('white cards on navy pages: link cards and <summary> use dark-on-light colors (axe color-contrast)', () => {
  assert.match(css, /\.theme-navy \.card:not\(\.card-navy\) details\.more > summary \{ color: var\(--blue\)/);
  assert.match(css, /\.theme-navy a\.card:not\(\.card-navy\) \{ color: var\(--ink\)/);
});
