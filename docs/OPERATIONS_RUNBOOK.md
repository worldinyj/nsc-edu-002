# SAFETY BLITZ 60 운영 안내서 (개발판 기준)

운영 판정은 아직 **NO-GO**예요. 이 문서는 승인 뒤 바로 쓸 수 있도록 미리 정리한 절차이며, 배포·비용·권한 변경은 사전 승인 대상입니다.

## 1. 실행
- Node 22 이상. `npm ci && npm start` (기본 포트 3000). 개발은 `npm run dev`.
- 상태 확인: `GET /api/health` → `{ ok, version, contentVersion, contentLabel, storage, releaseProfile, teacherLogin, contentAdmin }`. Cloud Run 앞단이 `/healthz`를 가로채므로 `/api/health`를 씁니다.

## 2. 환경 변수 (`.env.example`)
| 이름 | 필수 | 설명 |
|---|---|---|
| `RELEASE_PROFILE` | 운영 `production` | production은 합성·미승인 콘텐츠, 짧은 키를 거부하고 시작하지 않아요 |
| `TEACHER_KEY` | 예 | 24자 이상. 강사 로그인. 사람이 직접 Secrets에 넣습니다 |
| `TOKEN_SECRET` | 운영 예 | 32자 이상. 비우고 `STORAGE_MODE=file`이면 데이터 파일 옆 `*.token-secret`(0600)에 자동 생성 |
| `STORAGE_MODE` / `DATA_FILE` | 권장 `file` | file은 스냅샷+답변 저널(수락 전 동기 기록), 재시작 복구 |
| `PUBLIC_ORIGIN` | 권장 | QR 주소 기준 출처 |
| `TRUST_PROXY` | 프록시 뒤 `1` | 참가자 IP·HTTPS 판단(HSTS)에 X-Forwarded-* 사용 |
| `CONTENT_DIR` | 운영 예 | 승인판 폴더(`npm run approve:content`로 생성) |
| `CONTENT_ADMIN_KEY` | 선택 | 콘텐츠 검토 화면. 강사 키와 달라야 함 |
| `LOG_FORMAT` | 선택 | `text` 또는 `json`(production 기본) |
| `RATE_LIMIT_*`, `MIN_GROUP_SIZE` | 선택 | 기본 참가 200/분/IP, 로그인 10/분, 답변 10/초/참가자, 소집단 5명 |

## 3. 기록과 문의 대응
- 모든 응답에 `X-Request-Id`가 붙고, 서버 오류 안내 문구에도 같은 번호가 나와요.
- 기록 한 줄: 시각·요청 ID·메서드·경로·상태·처리 시간. 토큰·별명·참가 코드·쿼리는 남기지 않아요(세션 ID는 앞 4자만).
- 문의가 오면 요청 ID로 기록을 찾고, `[http] rid=… 처리 오류` 줄의 스택을 봅니다.

## 4. 장애와 복구
| 상황 | 동작·대응 |
|---|---|
| 프로세스 강제 종료 | file 저장소: 재시작 시 스냅샷+저널 재생. 시험 기준 158~565 ms 재기동, 수락된 답 유실 0 |
| 라운드 중 재시작 | 서버가 정한 마감 시각(endAt) 그대로 마감 |
| 예기치 못한 예외 | 기록 후 안전 종료(SIGTERM과 같은 절차) → 플랫폼 재시작에 맡김 |
| 스냅샷 손상 | `*.corrupt-시각`으로 옮기고 빈 상태로 시작(기록에 남음) |
| 참가 요청 폭주 | IP별 분당 한도(429). 한 NAT 뒤 교실은 200/분이면 충분(100명 부하 시험 통과) |

## 5. 백업·보존
- 끝난 수업은 하루 뒤 자동 삭제, 수업은 만든 지 12시간 뒤 자동 종료.
- 백업이 필요하면 `DATA_FILE`과 저널 파일을 수업이 없는 시간에 복사합니다(개인 실명 없음, 별명·응답 포함).
- 보존·삭제 기간은 기관 정책 승인 대상(운영 게이트).

## 6. 배포 전 점검표
1. CI 전부 통과(단위·리허설·부하·복구·3종 브라우저 E2E·성능 예산·npm audit).
2. 승인판 콘텐츠(`APPROVAL_RECORD.json` 확인), `RELEASE_PROFILE=production`으로 시작 성공.
3. 실기기 QR 입장(iOS Safari·Android Chrome), 프로젝터 가독성, 스크린리더 낭독 확인.
4. 보존/삭제·시상·소집단 기준 기관 승인.
5. 비용·계정·권한 승인 후 배포. 배포 직후 `/api/health`와 1라운드 리허설.
