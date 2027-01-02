# AI Studio Build 반입 프롬프트 (SAFETY BLITZ 60, 비공개 Preview)

업로드한 ZIP은 이미 동작하는 Node 22 서버(`npm start`, `PORT` 기본 3000)와 빌드 없는 정적 프런트(`public/`)입니다. 다음을 지켜 주세요.

1. 먼저 README.md, docs/TRD.md, docs/AI_STUDIO_HANDOFF.md를 읽고 현재 구조를 유지하세요. React로 재작성하거나 스택·데이터 구조를 바꾸지 마세요.
2. 코드를 고치기 전에 무엇을 왜 바꾸는지 먼저 알려 주고 제 확인을 기다려 주세요.
3. 강사 키·토큰 비밀값의 기본값을 코드에 넣지 마세요. 값은 Secrets(`TEACHER_KEY`, `TOKEN_SECRET`)로만 받습니다.
4. 정답·해설을 참가자/프로젝터 응답이나 정적 파일에 넣지 마세요. 라운드 결과 공개(RESULTS) 전에는 어떤 참가자 화면에도 정오를 보이지 않습니다.
5. 보안 헤더(CSP)를 넓히지 말고, iframe 허용은 `FRAME_ANCESTORS` 환경변수로만 조정하세요.
6. 실제 교육 콘텐츠는 포함되어 있지 않습니다(합성 데이터). 문항을 새로 만들거나 공식 문구처럼 바꾸지 마세요.
7. Publish(공개 배포), 공유 범위 변경, 결제·Firebase 연결은 하지 마세요.
8. 실행 확인: `/healthz`, 강사 로그인, 세션 생성, QR 표시, 참가, 3모드 1라운드 진행 결과를 알려 주세요.
