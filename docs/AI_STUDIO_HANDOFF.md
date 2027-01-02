# AI Studio Build 인계 (비공개 Preview 전용)

이 문서는 Google AI Studio Build에 **비공개 Preview**로 올릴 때의 절차다. 운영 배포(Publish), 공유 범위 변경, 결제 계정 활성화, Firebase 프로젝트 생성·IAM 변경은 사용자 사전 승인 후에만 진행한다.

## 1. 확인된 사실 (2027-01-02)
- 공식 문서(https://ai.google.dev/gemini-api/docs/aistudio-build-mode): 기본 프런트는 React, 서버는 Node.js 런타임, Secrets는 Settings에서 관리되며 서버 코드에서만 읽힘, 배포는 Cloud Run(요금 발생 가능), GitHub 가져오기와 양방향 동기화 지원.
- 같은 사용자의 SAFE CHOICE 작업 기록: GitHub 가져오기는 기본 브랜치(main)만 가져왔고, Code 보기의 ZIP 업로드로 반입했다. 컨테이너는 `npm start`, Node 22, 포트 3000. AI Studio의 Gemini가 임의로 파일을 고친 적이 있다(고정 기본 키 추가 등) → **동기화 전 변경 검토 필수**. 임베디드 미리보기에서 프로젝터 링크의 `#토큰`이 사라진 적이 있다 → 프로젝터 화면에 토큰 직접 입력 칸을 둠.

## 2. 반입 순서
1. 인계 ZIP(`SAFETY_BLITZ_60_DEV_<커밋>.zip`)의 SHA256을 `SHA256SUMS.txt`와 대조.
2. AI Studio에서 새 앱 또는 기존 `nsc-edu-002` 앱 → Code 보기 → ZIP 업로드. (main을 덮어쓰는 GitHub 동기화는 하지 않는다.)
3. Secrets 설정:
   - `TEACHER_KEY`: 24자 이상 무작위 값(사용자가 직접 입력)
   - `TOKEN_SECRET`: 32자 이상 무작위 값(재시작 후 토큰 유지)
   - `RELEASE_PROFILE=preview`, `STORAGE_MODE=memory`
   - `PUBLIC_ORIGIN`: Preview 출처(QR 주소 기준)
   - `FRAME_ANCESTORS`: `'self' https://aistudio.google.com` (임베디드 미리보기용)
   - `TRUST_PROXY=1` (Cloud Run 뒤에서 참가자별 IP로 요청 제한)
4. `/api/health`가(Cloud Run 앞단이 `/healthz`를 가로채 404를 돌려주므로 브라우저에서는 `/api/health`) `contentLabel: "합성 테스트 데이터 · 실제 교육 콘텐츠 아님"`을 반환하는지 확인. ZIP에는 실제 콘텐츠가 없다. 실제 콘텐츠는 공개 권한·승인 확인 후 별도로 `CONTENT_DIR`에 둔다.
5. Preview를 새 탭에서 열어 강사 로그인 → 세션 생성 → 프로젝터 열기 → 휴대폰 2대로 QR 입장 → 3모드 각 1라운드.
6. AI Studio 쪽에서 생긴 변경은 diff로 검토 후 개발 브랜치에 반영한다. 고정 기본 키, 인증 우회, iframe 허용 확대는 반영하지 않는다.

## 3. 주의
- Preview 주소가 소유자 Google 로그인을 요구하면 교육생 휴대폰에서 열리지 않을 수 있다. 이 경우 현장 시험은 승인된 별도 배포가 필요하며, 이는 운영 배포 승인 대상이다.
- `STORAGE_MODE=memory`는 컨테이너 재시작 시 세션이 사라진다. Cloud Run 인스턴스가 여러 개로 늘면 세션이 갈라지므로 Preview는 최대 인스턴스 1개 기준이다. 운영은 Firestore 어댑터(Phase 1) 후 판단.
- 운영 배포 판정: NO-GO (docs/ACCEPTANCE_MATRIX.md §3).
