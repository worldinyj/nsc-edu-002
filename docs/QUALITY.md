# SAFETY BLITZ 60 상용 품질 점검표

기준: 교육 현장에서 100명이 동시에 휴대폰으로 참가해도 끊기지 않고, 잘못된 입력·장애에도 안전하며, 누구나 쓸 수 있을 것. 근거는 모두 저장소 안 시험이나 CI 기록이에요.

| 영역 | 항목 | 상태 | 근거 |
|---|---|---|---|
| 안정성 | 100명×60초 동시 플레이 유실 0 | 완료 | `scripts/load-test.js`, CI 100명×15초 |
| 안정성 | 라운드 중 강제 종료 후 복구, 30분 반복 | 완료 | `scripts/recovery-test.js`(62회) |
| 안정성 | 재시작해도 참가자 연결 유지(서명 키 보관) | 완료 | `tests/server/config.test.js` |
| 안정성 | 예기치 못한 예외 기록 후 안전 종료 | 완료 | `server/index.js` |
| 오류 처리 | 모든 오류 JSON `{error:{code,message}}`, 5xx에 요청 ID | 완료 | `tests/http/fuzz.test.js` |
| 오류 처리 | 이상 입력 3,000건 5xx 0·프로토타입 오염 0 | 완료 | `tests/http/fuzz.test.js` |
| 오류 처리 | 사람용 404 안내 화면 | 완료 | `public/404.html`, 보안 시험 |
| 오류 처리 | 약한 네트워크: 답 재전송 중복 0, 끊김 안내·자동 재연결 | 완료 | 멱등키 시험, `wireNetworkBanner` |
| 보안 | 정답·점수는 공개 전 어디에도 없음(깊은 키 검사) | 완료 | `tests/http/flow.test.js`, E2E |
| 보안 | 역할별 서명 토큰, 수업 종료 시 전부 무효 | 완료 | `tests/http/auth.test.js` |
| 보안 | CSP(인라인 금지), nosniff, Referrer·Permissions·CORP, HTTPS일 때 HSTS | 완료 | `tests/http/security.test.js` |
| 보안 | 요청 크기 8KB 제한, 참가·로그인·답변 요청 한도 | 완료 | 보안·흐름 시험 |
| 보안 | 의존성 취약점 high 이상 0(CI 차단) | 완료 | CI `npm audit --audit-level=high` |
| 보안 | 실제 콘텐츠를 공개 저장소에 올리지 않음 | 완료 | `.gitignore`, 인계 ZIP 금지 파일 검사 |
| 개인정보 | 실명 없음, CSV 익명, 비동의자 별명 비공개, 소집단 통계 숨김 | 완료 | 리허설 70/70, E2E |
| 개인정보 | 기록에 토큰·별명·코드·쿼리 없음 | 완료 | `server/app.js` 요청 기록 |
| 개인정보 | 안내문 | 초안 | `docs/PRIVACY_NOTICE_DRAFT.md`(기관 검토 전 미표시) |
| 접근성 | axe WCAG 2.1 AA serious·critical 0(17개 화면, 3종 브라우저) | 완료 | E2E `audit()` |
| 접근성 | 휴대폰 6종 가로 넘침 0, 터치 영역 44px | 완료 | E2E |
| 접근성 | 대비 자동 계산, reduced motion, 키보드, 화면 낭독 알림 영역 | 완료 | `tests/ui/static.test.js` |
| 접근성 | 실제 스크린리더(VoiceOver·TalkBack) 낭독 | 남음 | 실기기 필요 |
| 성능 | 첫 화면 요청 8개·60KB 이하(압축), 다시 열면 304 | 완료 | `e2e/budget.spec.js` |
| 성능 | 답변 P95 1.6ms, 입장 P95 24ms, 결과 P95 130ms(로컬 100명) | 완료 | 부하 시험 기록 |
| 호환성 | Chromium·WebKit(Safari 엔진)·Firefox 수업 전체 | 완료 | CI `e2e` 3종 |
| 호환성 | 실제 iPhone Safari·Android Chrome QR 입장 | 남음 | 실기기 필요 |
| 운영 | 상태 확인 `/api/health`, 요청 ID 추적, JSON 기록 | 완료 | 운영 안내서 |
| 운영 | 강사 진행 안내서·운영 안내서 | 완료 | `docs/FACILITATOR_GUIDE.md`, `docs/OPERATIONS_RUNBOOK.md` |
| 콘텐츠 | 승인판 생성 절차(전 항목 승인일 때만) | 완료 | `npm run approve:content` |
| 콘텐츠 | 실제 콘텐츠 승인 | 남음 | 기관 담당자 |
| 운영 저장소 | 운영 저장소(Firestore 등) 결정·연결 | 남음 | 승인 필요 |

완료 26 / 30 · 남은 4개는 실기기 2, 기관 승인 1(콘텐츠), 운영 저장소 결정 1이며 개인정보 안내문은 초안까지.
