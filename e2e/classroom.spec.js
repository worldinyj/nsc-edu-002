// 실제 브라우저 수업 E2E: 강사 1(데스크톱) + 프로젝터 1 + 교육생 6(휴대폰 크기, 각자 별도 브라우저 컨텍스트).
// QR 주소(/j/코드)로 입장 → 3모드(원칙 스피드 매치 → 40속성 키워드 러시 → 직급 행동 디코더)를 차례로
// 15초씩 진행 → 서버 시각 자동 마감 → 결과 공개 → 강사·프로젝터·교육생 결과 화면 확인.
// 화면 캡처는 e2e-results/screens/에 남긴다. 합성 콘텐츠만 쓴다.
import { test, expect, devices } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';

const SHOTS = 'e2e-results/screens';
fs.mkdirSync(SHOTS, { recursive: true });
const MODES = [
  { key: 'principle_match', title: '원칙 스피드 매치' },
  { key: 'attribute_rush', title: '40속성 키워드 러시' },
  { key: 'role_decoder', title: '직급 행동 디코더' },
];
const PLAYERS = 6;
const PHONES = [devices['iPhone 13'], devices['Pixel 7'], devices['Galaxy S9+'], devices['iPhone SE'], devices['Pixel 5'], devices['iPhone 12']];

let phase = 'app'; // 시험 도구(캡처·axe)가 도는 중인지 구분
function watch(page, name, problems) {
  page.on('pageerror', (e) => problems.push(`${name} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error' || /Failed to load resource.*(401|409)/.test(m.text())) return;
    // WebKit: Playwright 화면 캡처가 스스로 주입하는 스타일이 CSP에 막히며 남는 경고(앱과 무관, 캡처 중에만 발생을 확인함)
    if (phase === 'screenshot' && /Refused to apply a stylesheet/.test(m.text())) return;
    problems.push(`${name} console[${phase}]: ${m.text()}`);
  });
}

async function shot(page, file) {
  phase = 'screenshot';
  // caret: 'initial' — 기본값(hide)은 Playwright가 스타일을 주입해 WebKit에서 CSP 위반 경고가 난다(앱 문제 아님)
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${file}.png`, fullPage: true, caret: 'initial' });
  await page.waitForTimeout(100);
  phase = 'app';
}

/** 접근성(axe, WCAG 2.1 AA serious·critical)·가로 넘침·터치 영역(휴대폰 44px) 점검. 문제는 problems에 모은다. */
const audits = [];
async function audit(page, name, problems, { phone = false } = {}) {
  await page.waitForTimeout(300); // 입장 애니메이션
  phase = 'axe';
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
  for (const v of bad) problems.push(`${name} a11y ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  const layout = await page.evaluate((isPhone) => {
    const out = { overflowX: document.documentElement.scrollWidth - window.innerWidth, small: [] };
    if (isPhone) {
      for (const el of document.querySelectorAll('button, a.btn, input[type=checkbox], input[type=radio], summary, input.input')) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || el.closest('[hidden]')) continue;
        const target = el.matches('input[type=checkbox], input[type=radio]') ? (el.closest('label') || el).getBoundingClientRect() : r;
        if (target.height < 44 - 0.5) out.small.push(`${el.tagName.toLowerCase()}#${el.id || ''}.${[...el.classList].join('.')} "${(el.textContent || el.value || '').trim().slice(0, 20)}" ${Math.round(target.height)}px`);
      }
    }
    out.text = (document.querySelector('main')?.innerText || '').replace(/\s+/g, ' ').slice(0, 500);
    return out;
  }, phone);
  await page.waitForTimeout(100);
  phase = 'app';
  if (layout.overflowX > 1) problems.push(`${name} 가로 넘침 ${layout.overflowX}px`);
  for (const sm of layout.small) problems.push(`${name} 작은 터치 영역: ${sm}`);
  audits.push({ name, a11yAll: axe.violations.map((v) => `${v.id}:${v.impact}:${v.nodes.length}`), overflowX: layout.overflowX, small: layout.small.length });
  console.log(`[화면] ${name}: ${layout.text}`);
}

const screen = (page, name) => page.locator(`[data-screen="${name}"]`);

/** 교육생 한 명이 마감될 때까지 문제를 푼다. skipEvery번째마다 건너뛰기. */
async function playUntilDone(page, { skipEvery = 0, stopAfter = Infinity } = {}) {
  let n = 0;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (!(await screen(page, 'play').isVisible())) {
      if ((await screen(page, 'locked').isVisible()) || (await screen(page, 'finished').isVisible()) || (await screen(page, 'results').isVisible())) return n;
      await page.waitForTimeout(150);
      continue;
    }
    if (n >= stopAfter) {
      await page.waitForTimeout(300);
      continue;
    }
    const prompt = await page.locator('#q-prompt').textContent({ timeout: 2000 }).catch(() => null);
    const idx = n;
    const skip = skipEvery && (idx + 1) % skipEvery === 0;
    const target = skip ? page.locator('#q-host [data-skip]') : page.locator('#q-host button.opt').nth(Math.floor(Math.random() * 3));
    const clicked = await target.click({ timeout: 1500 }).then(() => true).catch(() => false);
    if (!clicked) continue;
    n++;
    // 서버가 받아 다음 문항이 올 때까지(또는 마감) 기다린다
    await page.waitForFunction((p) => {
      const el = document.querySelector('#q-prompt');
      const play = document.querySelector('[data-screen="play"]');
      return !play || play.hidden || !el || el.textContent !== p;
    }, prompt, { timeout: 5000 }).catch(() => {});
  }
  return n;
}

/** Firefox는 isMobile·hasTouch를 지원하지 않으므로 화면 크기·UA만 쓴다. */
function phone(d, browserName) {
  if (browserName !== 'firefox') return d;
  const { isMobile, hasTouch, defaultBrowserType, ...rest } = d;
  return rest;
}

test('수업 한 번: QR 입장 → 3모드 연속 → 자동 마감 → 결과 공개(강사·프로젝터·교육생)', async ({ browser, browserName }) => {
  const tag = browserName;
  const problems = [];

  // ---- 강사 ----
  const tctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const teacher = await tctx.newPage();
  watch(teacher, 'teacher', problems);
  await teacher.goto('/teacher.html');
  await expect(teacher.locator('#demo-banner')).toBeVisible(); // /api/health로 시연 라벨
  await teacher.fill('#teacher-key', process.env.E2E_TEACHER_KEY);
  await teacher.click('#login-btn');
  await expect(teacher.locator('#setup-form')).toBeVisible();
  await teacher.check(`#setup-mode-${MODES[0].key}`);
  await teacher.fill('#setup-dur', '15');
  await shot(teacher, '01-teacher-setup');
  await audit(teacher, 'teacher-setup', problems);
  await teacher.click('#create-btn');
  await expect(teacher.locator('#join-code')).toHaveText(/^[A-Z2-9]{3} [A-Z2-9]{3}$/); // 읽어 주기 쉽게 3+3 띄어 표시
  const code = (await teacher.locator('#join-code').textContent()).replace(/\s/g, '');
  await expect(teacher.locator('#qr-box svg, #qr-box img')).toBeVisible();
  const projectorUrl = await teacher.locator('#projector-link').getAttribute('href');
  expect(projectorUrl).toContain('projector.html#t=');

  // ---- 프로젝터 ----
  const pctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const projector = await pctx.newPage();
  watch(projector, 'projector', problems);
  await projector.goto(projectorUrl);
  await expect(screen(projector, 'lobby')).toBeVisible();
  await expect(projector.locator('#pj-code')).toHaveText(`${code.slice(0, 3)} ${code.slice(3)}`);
  await expect(projector.locator('#pj-qr svg, #pj-qr img')).toBeVisible();
  await audit(teacher, 'teacher-console-lobby', problems);

  // ---- 교육생: QR 주소로 입장 ----
  const players = [];
  for (let i = 0; i < PLAYERS; i++) {
    const ctx = await browser.newContext({ ...phone(PHONES[i % PHONES.length], browserName), locale: 'ko-KR' });
    const page = await ctx.newPage();
    watch(page, `player${i}`, problems);
    const t0 = Date.now();
    await page.goto(`/j/${code}`);
    await expect(page).toHaveURL(new RegExp(`play\\.html\\?c=${code}`));
    await expect(page.locator('#join-code')).toHaveValue(code);
    await expect(page.locator('#code-ready')).toBeVisible(); // 코드 확인됨 → 버튼 한 번으로 입장
    if (i % 3 !== 2) await page.check('#consent'); // 1/3은 별명 비공개
    await page.click('#join-btn');
    await expect(screen(page, 'lobby')).toBeVisible();
    const alias = (await page.locator('#lobby-alias').textContent()).replace(/^내 별명 · /, '').trim();
    players.push({ page, ctx, alias, consent: i % 3 !== 2, joinMs: Date.now() - t0 });
    if (i === 0) await shot(page, '02-player-lobby');
    if (i < 2) await audit(page, `player${i}-lobby`, problems, { phone: true });
  }
  await expect(teacher.locator('#player-count')).toContainText(String(PLAYERS));
  await expect(projector.locator('#pj-count')).toContainText(String(PLAYERS));
  await shot(projector, '03-projector-lobby');
  await audit(projector, 'projector-lobby', problems);
  // 입장 화면(코드 직접 입력) 자체도 점검
  {
    const ctx = await browser.newContext({ ...phone(devices['iPhone SE'], browserName), locale: 'ko-KR' });
    const page = await ctx.newPage();
    await page.goto('/play.html');
    await expect(screen(page, 'join')).toBeVisible();
    await audit(page, 'player-join-manual', problems, { phone: true });
    await page.goto('/');
    await audit(page, 'home', problems, { phone: true });
    await ctx.close();
  }

  const summary = [];
  for (const [mi, mode] of MODES.entries()) {
    if (mi > 0) {
      // 다음 라운드 설정: 모드 바꾸고 저장
      await teacher.check(`#next-mode-${mode.key}`);
      await teacher.fill('#next-dur', '15');
      await teacher.click('#next-save');
      await expect(teacher.locator('#round-mode')).toContainText(mode.title);
    }
    await teacher.getByRole('button', { name: /라운드 시작 \(3초 카운트다운\)/ }).click();
    await expect(screen(players[0].page, 'countdown')).toBeVisible({ timeout: 5000 });
    await expect(screen(players[0].page, 'play')).toBeVisible({ timeout: 8000 });
    await expect(players[0].page.locator('.q-badge')).toBeVisible();
    if (mode.key === 'role_decoder') await expect(players[0].page.locator('.q-badge')).not.toHaveText(mode.title); // 직급 표시
    await shot(players[0].page, `1${mi}-player-play-${mode.key}`);
    if (mi === 0) await audit(players[3].page, 'player3-play(iPhone SE)', problems, { phone: true });
    await expect(screen(projector, 'play')).toBeVisible();
    await shot(projector, `1${mi}-projector-play-${mode.key}`);

    // 건너뛰기 버튼이 흰 카드 위에서 보이는 색인지(실제 브라우저 점검 결과 회귀 방지)
    const skipColor = await players[0].page.locator('#q-host [data-skip]').evaluate((el) => getComputedStyle(el).color);
    expect(skipColor).not.toBe('rgb(255, 255, 255)');

    const counts = await Promise.all(
      players.map((p, i) => (i === PLAYERS - 1 ? playUntilDone(p.page, { stopAfter: 0 }) : playUntilDone(p.page, { skipEvery: i === 0 ? 4 : 0 }))),
    );
    // 자동 마감(LOCKED) 확인
    for (const p of players) await expect(p.page.locator('[data-screen="locked"]:not([hidden]), [data-screen="finished"]:not([hidden])').first()).toBeVisible({ timeout: 20_000 });
    await expect(screen(players[0].page, 'locked')).toBeVisible({ timeout: 20_000 });
    await expect(teacher.locator('#results-flag')).toContainText('미리보기');
    await expect(screen(projector, 'locked')).toBeVisible();
    await shot(teacher, `2${mi}-teacher-locked-${mode.key}`);

    // 공개
    await teacher.getByRole('button', { name: /결과 공개/ }).click();
    await expect(teacher.locator('#results-flag')).toContainText('공개됨');
    await expect(screen(projector, 'results')).toBeVisible();
    for (const p of players) await expect(screen(p.page, 'results')).toBeVisible();
    await shot(teacher, `3${mi}-teacher-results-${mode.key}`);
    await shot(projector, `3${mi}-projector-results-${mode.key}`);
    await shot(players[0].page, `3${mi}-player-results-${mode.key}`);
    await audit(players[0].page, `player0-results-${mode.key}`, problems, { phone: true });
    await audit(players[PLAYERS - 1].page, `player-noanswer-results-${mode.key}`, problems, { phone: true });
    await audit(projector, `projector-results-${mode.key}`, problems);
    await audit(teacher, `teacher-results-${mode.key}`, problems);

    // 프로젝터에 비동의자 별명이 나오지 않는다
    const pjText = await projector.locator('main').innerText();
    for (const p of players.filter((x) => !x.consent)) expect(pjText).not.toContain(p.alias);
    // 무응답 참가자도 결과 화면이 깨지지 않는다
    await expect(players[PLAYERS - 1].page.locator('#res-h')).toBeVisible();
    // 건너뛴 참가자는 해설 목록이 있다
    await expect(players[0].page.locator('#res-review-card')).toBeVisible();
    summary.push({ mode: mode.key, clicks: counts });
  }

  // CSV 내려받기(익명)
  const [dl] = await Promise.all([teacher.waitForEvent('download'), teacher.click('#csv-btn')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  for (const m of MODES) expect(csv).toContain(`,${m.key},`);
  for (const p of players) expect(csv).not.toContain(p.alias);

  fs.writeFileSync(`e2e-results/summary-${tag}.json`, JSON.stringify({ code, players: players.map((p) => ({ joinMs: p.joinMs, consent: p.consent })), rounds: summary, audits, problems }, null, 2));
  expect(problems, problems.join('\n')).toEqual([]);
});
