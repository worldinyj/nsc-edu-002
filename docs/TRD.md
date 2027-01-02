# SAFETY BLITZ 60 — TRD v0.2 (공통 인터페이스 계약)

작성 2027-01-02 · 상태: 개발 브랜치 `develop/safety-blitz-60` 기준 · PRD v0.1(docs/PRD.md)을 구현 가능한 계약으로 구체화한 문서.

> 연속성 메모: 사용자 기록상 "Google AI Studio 인계 패키지(Node 서버, 234/234 로컬 테스트)"가 있었으나 이 세션에서 접근할 수 있는 저장소·Drive·메일에서 찾지 못했다. 따라서 본 구현은 `planning-docs` 브랜치의 기획 자료를 기준으로 한 **새 초안 구현**이며, 그 패키지의 연속 개발이 아니다. 패키지를 확보하면 본 계약과 대조해 병합한다.

## 1. 스택 결정
- 런타임: Node.js 22 (ESM, `"type":"module"`). AI Studio Build 컨테이너가 `npm start` + `PORT`(기본 3000)로 실행한다는 SAFE CHOICE 경험을 따른다.
- 런타임 의존성 최소화: 내장 `node:http`만 사용, 예외는 QR SVG 생성용 `qrcode`(npm) 1개.
- 테스트: 내장 `node:test` + 실제 로컬 HTTP(서버를 임시 포트로 띄워 fetch).
- 프런트: 빌드 없는 순수 HTML/CSS/ES module (`public/`). React 전환은 AI Studio 단계에서 선택.
- 저장소(Store): `STORAGE_MODE=memory`(기본) | `file`(JSON 스냅샷, 재시작 복구 시험용). Firestore 어댑터는 같은 인터페이스로 Phase 1에 추가(미구현, §7).

## 2. 디렉터리와 소유 트랙
| 경로 | 트랙 | 내용 |
|---|---|---|
| `content/schema/*.schema.json` | A | JSON Schema (draft 2020-12) |
| `content/synthetic/` | A | **합성 테스트 데이터**(공개 가능, 실제 문구 아님) |
| `content/private/` | A | 실제 사용자 제공 콘텐츠 위치. **git 제외**(.gitignore) |
| `server/content/loader.js` | A | 로드·검증·버전 메타 |
| `server/engine/deck.js` | A | 세 모드 덱 생성(결정적 시드) |
| `scripts/validate-content.js` | A | CLI 검증 |
| `tests/content/` | A | 콘텐츠·덱 테스트 |
| `public/` | B | 강사·참가자·프로젝터·연습 화면 |
| `docs/DESIGN.md`, `tests/ui/` | B | 디자인 토큰·화면 명세, 정적 UI 검사 |
| `server/index.js`, `server/app.js`, `server/config.js`, `server/auth.js`, `server/qr.js`, `server/ratelimit.js` | C | HTTP·보안 |
| `server/store/` | C | memory/file 저장소 |
| `server/engine/session.js`, `server/engine/scoring.js` | C | 상태기계·채점·집계 |
| `tests/server/`, `tests/http/`, `scripts/load-test.js` | C | 단위·HTTP 통합·부하 |
| `docs/*`(그 외), `README.md`, `scripts/make-handoff.*` | 리드 | 문서·통합·인계 |

## 3. 콘텐츠 계약 (트랙 A → C)
### 3.1 framework.json
```json
{ "schemaVersion":"1.0",
  "contentVersion":{"id":"fw-2026-12-31-r1","status":"draft|review|approved|published","synthetic":false,
                    "source":{"title":"...","type":"user_supplied","receivedAt":"2026-12-31","officialEdition":null},
                    "approvedBy":null,"approvedAt":null},
  "principles":[{"id":"PA","number":1,"shortTitle":"개인 책임","title":"원문 원칙 문장","english":"Personal Accountability",
                 "attributes":[{"id":"PA1","title":"규정","definition":"원문 정의","summary":null}]}]}
```
- 원문(`title`,`definition`)과 요약(`summary`, 승인된 것만)을 분리한다. 기존 planning-docs 파일(`source`,`principles`만 있음)도 읽을 수 있어야 한다(`contentVersion` 없으면 status=`review`로 간주).
- 검증: 원칙 10개, 코드 순서 PA QA CO LA DM WE CL PI RC WP, 속성 수 3·4·4·8·3·4·4·4·2·4=40, 속성 ID = 원칙ID+번호 연속, ID·제목 중복 금지, 빈 문자열 금지. **합성 데이터는 `synthetic:true`이며 개수·코드 구조만 같고 문구는 가짜.**

### 3.2 role_questions.json
```json
{"schemaVersion":"1.0","contentVersion":{...},
 "questions":[{"id":"ROLE-01","role":"senior|middle|junior|employee","prompt":"교육용 요약",
   "answerPrincipleId":"PA","optionPrincipleIds":["PA","WE","RC"],"attributeId":null,
   "sourceRef":{"role":"senior","principleId":"PA","excerptCue":"..."},"explanation":"...","reviewStatus":"draft|review|approved"}]}
```
- 검증: optionPrincipleIds 정확히 3개·중복 없음·정답 포함, 모두 framework에 존재, `attributeId`는 null(원문 매핑 없음), `sourceRef.principleId == answerPrincipleId`, `sourceRef.role == role`, ID 유일.

### 3.3 loader API (`server/content/loader.js`)
```js
loadContent({ dir, releaseProfile }) // -> ContentBundle, 실패 시 throw ContentError(issues[])
validateFramework(obj) / validateRoleQuestions(obj, framework) // -> {ok, issues:[{path,message}]}
// ContentBundle = { version:string, status, synthetic:boolean, label:string /* 화면 표시용 '합성 테스트 데이터' 등 */,
//   framework, roleQuestions, principleById: Map, attributeById: Map }
```
- 디렉터리 선택: `CONTENT_DIR` 환경변수 → 없으면 `content/private`(파일 있을 때) → `content/synthetic`.
- `releaseProfile === 'production'`이면 status가 `approved|published`가 아니거나 synthetic이면 throw.

### 3.4 deck API (`server/engine/deck.js`)
```js
MODES = ['principle_match','attribute_rush','role_decoder']
buildDeck(bundle, { mode, difficulty:'easy'|'normal', filters:{ principleIds?:string[], roles?:string[] }, seed:string })
// -> { deckId, mode, difficulty, filters, questions: ServerQuestion[] }  결정적: 같은 입력 = 같은 출력
ServerQuestion = { questionId, index, mode, prompt, promptMeta:{ role?:string, roleLabel?:string },
  options:[{ optionId, label, code }], answerOptionId, principleId, attributeId|null, sourceRef, explanation, reviewText }
publicQuestion(q) // -> { questionId, index, mode, prompt, promptMeta, options } (정답·해설·원칙·속성 제거)
```
- principle_match: 속성 1개당 1문항(필터 적용, 중복 없음). prompt=속성명(코드 숨김). 보기=원칙 3개(정답+시드 기반 2개), label=`shortTitle (코드)`.
- attribute_rush: 속성 1개당 1문항. prompt=승인된 summary가 있으면 summary, 없으면 원문 definition(속성명·코드가 문장에 포함되면 제거 검사). 보기=속성 3개, label=`속성명 (코드)`. normal: 같은 원칙 속성 우선, 부족(RC·DM 등)하면 다른 원칙에서 보충. easy: 다른 원칙 속성.
- role_decoder: role_questions 1건당 1문항. promptMeta.role/roleLabel 표시. 보기=optionPrincipleIds 원칙 3개. 역할 맞히기 문항 없음.
- optionId는 문항별 불투명 ID(`o1`..`o3` 시드 섞기)이며 label에 정답 단서 없음. 보기 순서도 시드로 섞는다.
- 필터 결과 문항 0개면 throw.

## 4. 상태기계·타이머 (트랙 C)
세션: `LOBBY → ENDED`. 라운드: `DRAFT → LOBBY → COUNTDOWN → PLAYING → LOCKED → RESULTS`, 또는 `CANCELLED`. 라운드마다 새 `roundId`. 한 세션에 동시에 활성(`DRAFT..LOCKED`) 라운드는 1개.
- `start`: `startAt = now + 3000`, `endAt = startAt + durationSec*1000`을 서버가 고정. COUNTDOWN→PLAYING, PLAYING→LOCKED 전환은 **요청 시점에 서버 시계로 평가**(lazy) + 타이머 보조. 클라이언트 시계는 표시용.
- LOCKED 시 즉시 채점·집계 계산(비공개). 강사 `reveal` → RESULTS(공개). 강사 `close`는 남은 시간과 무관하게 즉시 LOCKED.
- `settings` 변경은 다음에 생성되는 라운드부터 적용(진행 중 라운드의 덱·시간 불변).
- 연습 라운드(practiceRound): 대기실에서 강사가 연습 1문항 공개 가능, 미채점. (`POST .../practice`)

## 5. HTTP API (트랙 B ↔ C)
공통: JSON, 오류 `{ error:{ code, message } }`(message는 한국어). 시간은 epoch ms. 모든 상태 응답에 `serverNow` 포함. 인증 헤더는 `Authorization: Bearer <token>`.

| 메서드 경로 | 권한 | 요청 | 응답 |
|---|---|---|---|
| GET `/healthz`, `/api/health` | 없음 | | `{ok, version, contentVersion, contentLabel, storage}`. Cloud Run 앞단이 `/healthz`를 가로채므로 브라우저는 `/api/health` 사용 |
| POST `/api/teacher/login` | 없음 | `{key}` | `{teacherToken, expiresAt}` (TEACHER_KEY 일치, 시도 제한) |
| POST `/api/sessions` | teacher | `{settings?}` | `TeacherSession` |
| GET `/api/sessions/:sid` | teacher | `?since=&wait=1` | `TeacherSession` |
| PATCH `/api/sessions/:sid/settings` | teacher | `Settings` 일부 | `TeacherSession` |
| POST `/api/sessions/:sid/rounds` | teacher | | `TeacherSession` (새 라운드 LOBBY, 덱 고정) |
| POST `/api/sessions/:sid/rounds/:rid/start` | teacher | | `TeacherSession` |
| POST `/api/sessions/:sid/rounds/:rid/close` | teacher | | 즉시 마감 |
| POST `/api/sessions/:sid/rounds/:rid/reveal` | teacher | | RESULTS 공개 |
| POST `/api/sessions/:sid/rounds/:rid/cancel` | teacher | `{reason}` | CANCELLED(결과 폐기) |
| POST `/api/sessions/:sid/practice` | teacher | `{on:boolean}` | 연습 문항 표시/해제 |
| POST `/api/sessions/:sid/end` | teacher | | ENDED, 참가자·프로젝터 토큰 무효 |
| GET `/api/sessions/:sid/export.csv` | teacher | | 익명 집계 CSV(라운드×문항, 소집단 규칙 적용) |
| GET `/api/sessions/:sid/qr.svg` | teacher 또는 projector | | QR SVG(joinUrl) |
| GET `/api/join/:joinCode` | 없음 | | `{ok, contentLabel}` 코드 유효성만 |
| POST `/api/join` | 없음 | `{joinCode, alias?, showAlias:boolean}` | `{playerToken, playerId, alias, sessionId}` |
| GET `/api/play/state` | player | `?since=&wait=1` | `PlayerState` |
| POST `/api/play/answer` | player | `{roundId, questionId, optionId|null, idempotencyKey}` | `AnswerAck` |
| GET `/api/play/result` | player | `?roundId=` | `PlayerResult`(RESULTS 이후만) |
| POST `/api/play/consent` | player | `{showAlias:boolean}` | `{showAlias}` 철회 즉시 반영 |
| POST `/api/play/practice-answer` | player | `{optionId}` | 연습 문항 즉시 피드백(미채점) |
| GET `/api/projector/state` | projector | `?since=&wait=1` | `ProjectorState` |
| GET `/api/practice/deck` | player | `?mode=&...` | 개인 연습 덱(시간 제한 없음). 본인 세션 라운드가 COUNTDOWN/PLAYING이면 403 |
| POST `/api/admin/login` | 없음 | `{key}` | `{adminToken, expiresAt}` (CONTENT_ADMIN_KEY, 강사 키와 달라야 함) |
| GET `/api/admin/content` | admin | | 검토 보고서: 원문·정답·해설·자동 점검 힌트·덱 통계(콘텐츠 변경 없음) |
| POST `/api/practice/check` | player | `{deckId, questionId, optionId}` | `{correct, answerOptionId, explanation}` 동일 조건 |

롱폴: `wait=1&since=<version>`이면 버전이 바뀌거나 25초가 지나면 응답. 버전은 세션 단위 단조 증가 정수 `version`.

### 5.1 자료형
```ts
Settings = { mode, durationSec /*15..300, 기본 60*/, difficulty /*'normal'*/, filters:{principleIds?:[],roles?:[]},
             showRanking:boolean /*공동 1위 별명 공개, 기본 true*/, minGroupSize /*5*/ }
RoundPublic = { roundId, mode, state, durationSec, startAt|null, endAt|null, total /*문항 수*/, contentLabel, cancelled?:{reason} }
TeacherSession = { sessionId, joinCode /*6자리 대문자+숫자, 헷갈리는 0/O/1/I 제외*/, joinUrl, projectorToken, projectorUrl,
  state, version, serverNow, settings, nextRoundSettings, playerCount, round: RoundPublic|null,
  live:{ answeredPlayers, finishedPlayers, totalAnswers } /*정답 정보 없음*/, results: Results|null /*LOCKED 이후*/,
  practice:{ on, question|null }, history:[{roundId,mode,state}] , demoLabel:string|null }
PlayerState = { sessionId, state, version, serverNow, me:{ playerId, alias, showAlias }, round: RoundPublic|null,
  practice:{ on, question /*publicQuestion*/|null },
  play:{ nextIndex, answeredCount, skippedCount, finished:boolean, question: PublicQuestion|null } /*PLAYING일 때만*/ }
AnswerAck = { accepted:boolean, duplicate:boolean, reason?:'LOCKED'|'OUT_OF_ORDER'|'BAD_OPTION'|'NOT_PLAYING'|'STALE_ROUND',
  nextIndex, answeredCount, skippedCount, finished, nextQuestion: PublicQuestion|null, serverNow }  // 정오 정보 없음
PlayerResult = { roundId, mode, score, answered, skipped, unanswered, total, accuracy /*answered>0 ? score/answered : null*/,
  isCoWinner, review:[{ questionId, prompt, yourOptionLabel|null, correctLabel, explanation, principleId }] /*오답·스킵*/,
  byPrinciple:[{principleId, shortTitle, correct, asked}] }
Results = { roundId, mode, participants, submittedPlayers, topScore, coWinners:{ aliases:[] /*동의자만*/, hiddenCount, none:boolean },
  suppressed:boolean /*participants<minGroupSize*/, distribution:[{score,count}]|null,
  byPrinciple:[{principleId, shortTitle, correct, answered, unanswered, rate|null}]|null,
  confusing:[{questionId, prompt, correctLabel, wrongRate, answered}] /*최대 3, 소집단이면 null*/,
  explanations:[{questionId, prompt, correctLabel, explanation}] }
ProjectorState = { sessionId, state, version, serverNow, joinCode, joinUrl, playerCount, round, live:{finishedPlayers, answeredPlayers},
  results: Results|null /*RESULTS에서만*/, practice:{ on, question|null }, demoLabel }
```

## 6. 보안·공정성 규칙 (필수)
1. 정답(`answerOptionId`), 해설, 정오 여부는 **라운드가 RESULTS가 되기 전** 어떤 참가자·프로젝터 응답에도 포함하지 않는다. 강사 응답에는 LOCKED 이후 `results`만.
2. 답변 검증 순서: 토큰 유효 → 세션 활성 → roundId 현재 라운드 → 상태 PLAYING(서버 시계, `now < endAt`) → questionId == deck[nextIndex] → optionId ∈ 보기 또는 null(스킵) → 트랜잭션(답 저장, 점수, nextIndex++).
3. 멱등성: `(playerId, idempotencyKey)` 재요청은 최초 결과를 그대로 반환(`duplicate:true`). 같은 문항에 다른 키로 재제출하면 `OUT_OF_ORDER`(첫 유효 답만 채점).
4. 마감 후 새 응답 거부(`LOCKED`). 지난 라운드 ID는 `STALE_ROUND`.
5. 토큰: HMAC-SHA256(`TOKEN_SECRET`, 미설정 시 기동 시 랜덤) 서명 `role.sessionId.subjectId.exp.sig`. 세션 종료 시 세션 epoch 증가로 전부 무효.
6. 역할 분리: teacher / projector(읽기 전용, 세션 한정) / player(자기 정보만). 다른 세션 리소스 접근 시 403/404.
7. 요청 제한: IP별 join 200/분(교실이 한 공용 IP 뒤에 있는 경우 고려, `RATE_LIMIT_JOIN_PER_MIN`), login 10/분, answer 10/초(플레이어별), 본문 크기 8KB.
8. 개인정보: 실명·사번·이메일 미수집. 별명은 자동 생성 기본, 직접 입력은 12자 이하·공백/특수문자 제한, 표시 동의(`showAlias`) 없으면 어디에도 노출 안 함. 로그에 토큰·별명 미기록.
9. 보안 헤더: CSP(`default-src 'self'`; `frame-ancestors`는 `FRAME_ANCESTORS` 환경변수, 기본 `'self'`), `X-Content-Type-Options`, `Referrer-Policy: no-referrer`. 정적 JSON 공개 파일에 정답 포함 금지(테스트로 검사).
10. 공동 1위: topScore>0인 동점자 전원. 전원 0점/무응답이면 `none:true`. 하위권·개인 점수는 프로젝터에 없음.
11. 소집단: participants < minGroupSize(기본 5)이면 분포·원칙별 비율·헷갈린 문항을 숨기고(`suppressed:true`) 참여 인원과 해설만.

## 7. 환경변수
| 이름 | 기본 | 설명 |
|---|---|---|
| `PORT` | 3000 | |
| `RELEASE_PROFILE` | `preview` | `production`이면 승인 콘텐츠·TEACHER_KEY·TOKEN_SECRET·PUBLIC_ORIGIN 필수, 시연 라벨 없음 |
| `TEACHER_KEY` | (없음) | 강사 키 24자 이상. preview에서 없으면 기동은 하되 강사 로그인 불가(고정 기본 키 금지) |
| `TOKEN_SECRET` | 랜덤 | 재시작 후 토큰 유지하려면 설정 |
| `PUBLIC_ORIGIN` | 요청 Host | QR joinUrl 생성 기준 |
| `CONTENT_DIR` | 자동 | §3.3 |
| `STORAGE_MODE` | `memory` | `memory`·`file` |
| `DATA_FILE` | `./data/state.json` | file 모드 |
| `FRAME_ANCESTORS` | `'self'` | AI Studio 미리보기용 `https://aistudio.google.com` 등 |
| `MIN_GROUP_SIZE` | 5 | 소집단 기준(기관 정책 검토 대상) |
| `CONTENT_ADMIN_KEY` | (없음) | 콘텐츠 검토 화면(`/admin.html`) 키, 24자 이상·강사 키와 다름. 없으면 기능 꺼짐 |
| `TRUST_PROXY` | 0 | Cloud Run 등 프록시 뒤에서 X-Forwarded-For로 IP별 제한 |

## 8. 미구현·후속(Phase 1)
Firestore/Firebase Auth 어댑터와 Security Rules, Emulator 시험, App Check, 콘텐츠 관리자 승인 화면, 보존기간 자동 삭제 배치. 본 문서의 Store 인터페이스(`server/store/index.js`: `get(sessionId)`, `put(session)`, `findByJoinCode(code)`, `list()`)에 맞춰 추가한다.

## 9. 구현 중 확정된 세부(2027-01-02 통합)
- optionId는 `o`+시드 기반 3자(base36), questionId는 `q`+순번+4자. 정답 코드에서 파생하지 않는다.
- 덱은 `contentVersion`, `contentLabel`, `total`도 반환. `sourceRef.kind`(attribute|role_question) 포함.
- `TeacherSession.settings`는 현재 라운드 설정, `nextRoundSettings`는 강사가 편집하는 다음 라운드 설정.
- 소집단(participants < minGroupSize)이어도 공동 1위 카드(동의한 별명만)와 topScore는 표시. 분포·원칙별 비율·헷갈린 문항은 숨김.
- 마감 이후에도 같은 멱등키 재전송은 최초 응답을 그대로 돌려준다(새 응답은 LOCKED 거부).
- `qr.svg`는 `?t=` 토큰도 허용(이미지 태그 호환). CSP가 `blob:` 이미지를 막으므로 강사·프로젝터 화면은 SVG를 정리해 인라인 삽입.
- `answeredCount`는 스킵 제외. 참여자(participants)는 마감 전 입장한 전원(무응답 포함).
- 라운드 취소 시 해당 라운드 응답 삭제. 종료 세션은 24시간 후 메모리에서 제거.
- 연습 응답(`practice/check`, `play/practice-answer`)은 `correctLabel`을 돌려준다(연습은 미채점·시간 제한 없음, 본인 세션 라운드 진행 중에는 거부).
- file 저장소는 라운드 덱을 서버 스냅샷에 보관하고, 승인된 답변을 응답 전에 저널에 기록(kill -9 내구성, 전원 차단 내구성은 아님).
- 요청 제한 기본: join 200/분/IP, `TRUST_PROXY=1`이면 X-Forwarded-For 사용.
- 역할 `admin`(콘텐츠 관리자) 추가: 강사·프로젝터·참가자 API 접근 불가, 관리자 보고서만 읽음. 검토 의견은 브라우저에서 JSON/CSV로 내려받고 서버 콘텐츠는 바꾸지 않는다. 공식 승인은 콘텐츠 파일의 contentVersion(status, approvedBy, approvedAt) 갱신으로만 반영.
- 직급 디코더 실제 문항에는 QA·DM·WP 정답이 없어 해당 원칙만 고르면 빈 덱 오류(EMPTY_DECK).
