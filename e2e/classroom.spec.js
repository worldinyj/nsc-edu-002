// 실제 브라우저 수업 E2E: 강사 1(데스크톱) + 프로젝터 1 + 교육생 6(휴대폰 크기, 각자 별도 브라우저 컨텍스트).
// QR 주소(/j/코드)로 입장 → 3모드(원칙 스피드 매치 → 40속성 키워드 러시 → 직급 행동 디코더)를 차례로
// 15초씩 진행 → 서버 시각 자동 마감 → 결과 공개 → 강사·프로젝터·교육생 결과 화면 확인.
// 화면 캡처는 e2e-results/screens/에 남긴다. 합성 콘텐츠만 쓴다.
import { test, expect, devices } from '@playwright/test';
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

function watch(page, name, problems) {
  page.on('pageerror', (e) => problems.push(`${name} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource.*(401|409)/.test(m.text())) problems.push(`${name} console: ${m.text()}`);
  });
}

async function shot(page, file) {
  await page.screenshot({ path: `${SHOTS}/${file}.png`, fullPage: true });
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

test('수업 한 번: QR 입장 → 3모드 연속 → 자동 마감 → 결과 공개(강사·프로젝터·교육생)', async ({ browser }) => {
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

  // ---- 교육생: QR 주소로 입장 ----
  const players = [];
  for (let i = 0; i < PLAYERS; i++) {
    const ctx = await browser.newContext({ ...PHONES[i % PHONES.length], locale: 'ko-KR' });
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
  }
  await expect(teacher.locator('#player-count')).toContainText(String(PLAYERS));
  await expect(projector.locator('#pj-count')).toContainText(String(PLAYERS));
  await shot(projector, '03-projector-lobby');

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

  fs.writeFileSync('e2e-results/summary.json', JSON.stringify({ code, players: players.map((p) => ({ joinMs: p.joinMs, consent: p.consent })), rounds: summary, problems }, null, 2));
  expect(problems, problems.join('\n')).toEqual([]);
});
