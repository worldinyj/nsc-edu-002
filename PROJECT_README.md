# SAFETY BLITZ 60 / NSC-EDU-002
10원칙 40속성과 직급별 행동규범을 QR로 접속하여 1분 동안 복습하는 세 가지 교실 게임 기획.

지정 GitHub: https://github.com/worldinyj/nsc-edu-002
개발/배포: Google AI Studio Build 및 Firebase 권장. 실제 사건 기반 NSC-EDU-001 프로젝트와 별개.

- docs/PRD.md: 게임 기획, UX, 채점, 데이터, 인수 테스트.
- content/framework.json: 10원칙/40속성의 사용자 제공 정의.
- content/role_questions.json: 네 역할이 포함된 21개 교육용 요약 문항(검토 후 공개).
- prompts/AI_STUDIO_BUILD_PROMPT.md: 빌드 시작 프롬프트.
- demo/SAFE60_demo.html: 단일 기기 오프라인 시연용. QR 다기기 및 실제 DB 연동 없음. Node 스텁에서 문제 생성·타이머·중복 응답 처리 확인, 실제 브라우저/교육장 검증은 별도. 단일 기기 학습용은 선택 즉시 피드백을 표시하며, 실제 다기기 경쟁 모드는 정답 공개를 종료 후로 제한합니다. 이 HTML은 직접 열어보는 시연 파일이며 운영 앱은 아닙니다.

교육 기념품은 강사가 앱 외부에서 전달. 유료 참가·복권·도박·결제 기능 없음. 점수를 실제 안전문화 수준 및 업무능력으로 해석하지 않는다.
기획 파일을 준비했으며 앱 개발·배포는 미실행. GitHub 접근·기존 파일/브랜치 확인 후 사용자 승인된 범위에서 진행.

## GitHub 기획 검토 브랜치
이 브랜치에는 빠르게 읽고 Google AI Studio에 제공할 수 있도록 개별 파일을 루트에 두었습니다. 기존 README는 그대로 유지합니다. 전체 원래 폴더 구조는 `nsc-edu-002_planning.zip`에 포함되어 있습니다. 기존 개발 구조에 맞춰 내용을 이동하거나 압축을 풀고 검토한 뒤 사용하세요.
