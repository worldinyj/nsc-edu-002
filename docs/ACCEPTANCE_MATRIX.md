# SAFETY BLITZ 60 — ACCEPTANCE MATRIX (2027-01-02)

모든 수치는 이 문서 작성 시점의 실제 실행 결과다. 이전 기록(234/234, 232/249)은 다른 패키지 결과이며 여기에 포함하지 않는다.

## 1. 자동화 검증 (로컬, Node 22.24, 실제 로컬 HTTP)
| 범주 | 명령 | 결과 |
|---|---|---|
| 전체 회귀 | `npm test` | 135 통과 / 0 실패 / 0 건너뜀 (로컬, 비공개 콘텐츠 포함, 콘텐츠 검토 API 4건·UI 검사 포함). 깨끗한 clone + `npm ci`: 125 통과 / 0 실패 / 1 건너뜀(비공개 콘텐츠 시험 묶음), `npm audit` 취약점 0 |
| 콘텐츠 스키마·원문·정답·중복·보기·결정성 | `node --test "tests/content/*.test.js"` | 51 통과 |
| 비공개 실제 콘텐츠 구조(10/40, 21문항) | `tests/content/private-content.test.js`, `npm run validate:content -- content/private` | 통과 (로컬 전용) |
| 서버 상태기계·채점(동점·0점·스킵·소집단·동의) | `node --test "tests/server/*.test.js"` | 23 통과 |
| HTTP 통합(권한·정답 차단·중복·지연·재접속·취소·종료·CSV·헤더·콘텐츠 관리자 역할) | `node --test "tests/http/*.test.js"` | 27 통과 |
| UI 정적 검사(대비·44px·reduced motion·인라인 스크립트 없음·정답 문자열 없음) | `node --test tests/ui/` | 32 통과 |
| 부하 100명 × 60초 | `node scripts/load-test.js --players 100 --duration 60` | 통과: 입장 100/100, 답변 4,394건 전송·4,000 승인·394 중복 응답, 유실 0·초과 0, HTTP 실패 0, 답변 P95 1.6 ms, 입장 P95 23.9 ms, 결과 P95 130 ms |
| 강제 종료 복구 | `node scripts/recovery-test.js` | 통과: kill -9 후 158 ms 재기동, 토큰·진행·점수 복구, 원래 endAt에 마감 |
| 30분 장애/복구 반복 | `node scripts/recovery-test.js --players 50 --minutes 30` | 통과: 62회 사이클(라운드 중 kill -9 → 재기동) 모두 통과, 승인 답변 유실 0, 최대 재기동 565 ms(세션이 쌓일수록 증가, 158→565 ms) |

## 1-1. AI Studio 비공개 Preview 실제 브라우저 확인 (2027-01-02, Windows Chrome, 임베디드 미리보기)
| 항목 | 결과 |
|---|---|
| 새 비공개 앱에 ZIP 반입·기동(`npm run dev`, Node, 포트 3000) | 통과: 첫 화면 렌더, 정적 파일·API 응답 |
| 발견 1: Cloud Run 앞단이 `/healthz`를 가로채 구글 404 반환 → 시연 라벨이 안 보임 | 수정: 브라우저는 `/api/health` 사용(시험 추가) |
| 발견 2: 남색 화면의 흰 카드 안 보조 글자가 밝은 회색(대비 부족) | 수정: 카드 안에서는 `--ink-muted`(시험 추가) |
| 강사 로그인 이후 흐름 | 미실행: `TEACHER_KEY`는 사용자가 직접 입력해야 함 |

## 2. 미실행·환경 차단
| 항목 | 사유 |
|---|---|
| 실제 브라우저 E2E (Chromium/Playwright) | 이 클라우드 환경에서 브라우저 다운로드 호스트 접근 차단. 모의 DOM 결과를 실제 브라우저 통과로 간주하지 않음 |
| Firestore Emulator 규칙/권한/트랜잭션 | Firestore 어댑터 미구현(Phase 1) |
| 2대 이상 실기기 QR, iOS Safari, Android Chrome, 스크린리더, 프로젝터 | 실기기 필요 |
| QR→대기실 15초 실측 | 실기기 필요 |

## 3. 운영 인수 게이트 (운영 GO 조건)
| 게이트 | 상태 |
|---|---|
| 콘텐츠 공식 판본·콘텐츠 관리자 승인 | 미완 |
| 콘텐츠 공개 권한 확인 | 미완 |
| 개인정보 보존/삭제 정책 기관 승인 | 미완 |
| 기관 시상 규정(공동 1위·기념품) | 미완 |
| 소집단 공개 기준(기본 5명) 확정 | 미완 |
| 실기기·브라우저 인수(§2) | 미완 |
| 파일럿 수업 | 미완 |
| 운영 계정·비용·보안·복구 절차 | 미완 |
| 원격 CI 통과 | 완료 (GitHub Actions `ci`: npm test·콘텐츠 검증·100명 부하·복구) |
| Firestore/Auth 또는 운영 저장소 결정 | 미완 |

운영 인수 1 / 10. **판정: NO-GO** (운영 배포 승인 기준 미충족).
