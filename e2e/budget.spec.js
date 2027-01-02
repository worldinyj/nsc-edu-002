// 성능 예산: 교육 현장 휴대폰·공용 와이파이에서도 빨리 뜨도록 첫 화면 요청 수·전송량을 제한하고,
// 다시 열 때는 바뀌지 않은 파일을 304로 재사용하는지 확인한다(실제 브라우저, 압축 포함 전송 크기).
import { test, expect, devices } from '@playwright/test';

const PAGES = [
  { path: '/', name: '처음 화면', maxRequests: 8, maxKB: 45 },
  { path: '/play.html', name: '참가 화면', maxRequests: 8, maxKB: 60 },
  { path: '/teacher.html', name: '강사 화면', maxRequests: 8, maxKB: 60 },
  { path: '/projector.html', name: '프로젝터 화면', maxRequests: 8, maxKB: 60 },
];

for (const pg of PAGES) {
  test(`성능 예산: ${pg.name} 요청 ${pg.maxRequests}개·${pg.maxKB}KB 이하, 다시 열면 재사용`, async ({ browser, browserName }) => {
    const opts = browserName === 'firefox' ? { viewport: devices['Pixel 5'].viewport } : { ...devices['Pixel 5'] };
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    const seen = [];
    page.on('requestfinished', async (req) => {
      const res = await req.response();
      const sizes = await req.sizes().catch(() => null);
      seen.push({ url: req.url(), status: res ? res.status() : 0, bytes: sizes ? sizes.responseBodySize + sizes.responseHeadersSize : 0, encoding: res ? (await res.allHeaders())['content-encoding'] || '' : '' });
    });
    const t0 = Date.now();
    await page.goto(pg.path, { waitUntil: 'networkidle' });
    const loadMs = Date.now() - t0;
    const first = seen.splice(0);
    const kb = first.reduce((a, r) => a + r.bytes, 0) / 1024;
    console.log(`[예산] ${browserName} ${pg.name}: 요청 ${first.length}개, ${kb.toFixed(1)}KB, ${loadMs}ms`);
    expect(first.length).toBeLessThanOrEqual(pg.maxRequests);
    expect(kb).toBeLessThanOrEqual(pg.maxKB);
    // 텍스트 파일(HTML·CSS·JS)은 압축해서 보낸다(512바이트 미만 제외)
    for (const r of first.filter((x) => /\.(css|js)$/.test(new URL(x.url).pathname) && x.status === 200)) expect(r.encoding, r.url).toMatch(/br|gzip/);
    // 다시 열기: 바뀌지 않은 CSS·JS는 304(또는 브라우저 캐시)로 재사용
    await page.reload({ waitUntil: 'networkidle' });
    const again = seen.splice(0).filter((x) => /\.(css|js)$/.test(new URL(x.url).pathname));
    expect(again.every((r) => r.status === 304 || r.status === 200 && r.bytes === 0), JSON.stringify(again.map((r) => [new URL(r.url).pathname, r.status, r.bytes]))).toBe(true);
    await ctx.close();
  });
}
