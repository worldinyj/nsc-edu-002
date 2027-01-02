# nsc-edu-002 · SAFETY BLITZ 60

60초 원자력안전문화 워밍업 게임 3종(원칙 스피드 매치, 40속성 키워드 러시, 직급 행동 디코더). 강사가 QR과 6자리 코드를 보여주면 교육생은 앱 설치·실명 없이 휴대폰으로 참여한다. 점수는 기억 학습용이며 안전문화 수준이나 업무 평가가 아니다. 유료 참가·추첨·결제 기능은 없다.

> 개발 브랜치 `develop/safety-blitz-60` · 비공개 Preview 준비 단계 · **운영 배포 NO-GO**
> 저장소에는 **합성 테스트 데이터**만 있다. 실제 10원칙·40속성·직급별 문항은 공개 권한과 콘텐츠 승인 전 커밋하지 않는다.

## 실행
```bash
npm install            # 런타임 의존성: qrcode 1개
TEACHER_KEY='24자 이상 무작위 값' npm start   # http://localhost:3000
```
- 콘텐츠 검토: `/admin.html` (`CONTENT_ADMIN_KEY` 필요, 검토 의견만 내보내고 콘텐츠는 바꾸지 않음)
- 강사: `/teacher.html` · 참가: `/j/<코드>` 또는 `/play.html` · 프로젝터: 강사 화면의 "프로젝터 열기" · 혼자 연습: `/practice.html`
- 실제 콘텐츠를 로컬에서 쓰려면 `content/private/`(git 제외)에 `framework.json`, `role_questions.json`을 두거나 `CONTENT_DIR`을 지정한다.

## 시험
```bash
npm test                                   # 전체 회귀(node:test, 실제 로컬 HTTP)
npm run validate:content -- content/synthetic
node scripts/load-test.js --players 100 --duration 60 --out load.json
node scripts/recovery-test.js --minutes 30
```

## 환경변수
`.env.example`과 `docs/TRD.md` §7 참고. `TEACHER_KEY`가 없으면 서버는 뜨지만 강사 로그인은 막힌다(고정 기본 키 없음). Cloud Run/AI Studio 뒤에서는 `TRUST_PROXY=1`.

## 문서
- `docs/PRD.md` 제품 요구 · `docs/TRD.md` API·데이터·타이머·권한 계약 · `docs/DESIGN.md` 화면·토큰·접근성
- `docs/TASK_LIST.md` REQ별 상태와 다음 작업 · `docs/ACCEPTANCE_MATRIX.md` 시험 결과와 운영 게이트
- `docs/AI_STUDIO_HANDOFF.md`, `prompts/AI_STUDIO_IMPORT_PROMPT.md` AI Studio 비공개 Preview 인계

## 구조
```
server/   app.js(라우팅·보안) engine/(session·scoring·deck) content/loader.js store/(memory·file)
public/   index·teacher·play·projector·practice 화면 (빌드 없는 HTML/ES module)
content/  schema/ synthetic/ private/(git 제외)
tests/    content/ server/ http/ ui/
scripts/  validate-content · load-test · recovery-test · make-handoff
```
