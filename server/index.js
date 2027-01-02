// SAFETY BLITZ 60 서버 진입점: npm start
import { loadConfig, ConfigError } from './config.js';
import { createApp } from './app.js';

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}
config.logRequests = process.env.LOG_REQUESTS !== '0';
config.logger = { info: (m) => console.log(m), error: (m) => console.error(m) };

let app;
try {
  app = createApp(config);
} catch (err) {
  // 콘텐츠 검증 실패(ContentError) 등: 항목을 출력하고 종료
  console.error(`[startup] ${err.message}`);
  if (Array.isArray(err.issues)) for (const i of err.issues.slice(0, 30)) console.error(`  - ${i.path}: ${i.message}`);
  process.exit(1);
}

if (config.releaseProfile === 'preview' && !(config.teacherKey && config.teacherKey.length >= 24)) {
  console.warn('[startup] TEACHER_KEY가 없거나 24자 미만입니다. 강사 로그인은 503으로 거절됩니다.');
}
if (config.tokenSecretSource === 'file') console.log('[startup] TOKEN_SECRET 미설정: 데이터 파일 옆에 만든 서명 키를 사용합니다(재시작해도 참가자 연결 유지).');
else if (!config.tokenSecretProvided) console.warn('[startup] TOKEN_SECRET 미설정: 재시작하면 기존 토큰이 무효가 됩니다(STORAGE_MODE=file이면 자동으로 유지됨).');

app.server.listen(config.port, config.host, () => {
  const addr = app.server.address();
  console.log(
    `[startup] SAFETY BLITZ 60 v${config.appVersion} listening on ${addr.address}:${addr.port} ` +
      `(profile=${config.releaseProfile}, storage=${app.store.kind}, content=${app.bundle.version})`,
  );
});

let stopping = false;
async function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  console.log(`[shutdown] ${sig}`);
  const t = setTimeout(() => process.exit(0), 5000);
  t.unref();
  try {
    await app.close();
  } catch (err) {
    console.error(err);
  }
  process.exit(0);
}
// 예상하지 못한 오류: 기록만 남기고(개인 정보 없음) 처리 중이던 요청 외에는 계속 운영. 동기 예외는 안전하게 종료 후 재시작에 맡긴다.
process.on('unhandledRejection', (err) => console.error(`[error] 처리되지 않은 비동기 오류: ${err && err.stack ? err.stack : err}`));
process.on('uncaughtException', (err) => {
  console.error(`[fatal] 처리되지 않은 예외: ${err && err.stack ? err.stack : err}`);
  shutdown('uncaughtException');
});
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
