# unified-chat-lab

신규 도우미 통합 채팅의 외부 플랫폼 연동(FLEXTV · YouTube · 치지직 · SOOP · 투네이션)을 **회사 DB · Redis · 개발 서버 없이** 이 PC 에서 개발 · 검증하는 독립 프로젝트입니다. 의존 패키지는 `ws` 하나(투네이션 WebSocket 연결용, `npm install`). Node 22.18+ 필요.

## 실행 (Windows)
1. Node.js 22.18 이상 설치
2. `start.cmd` 더블클릭 (또는 `npm start`) → http://localhost:4173
3. 처음 실행하면 `.env` 가 `.env.example` 에서 만들어집니다. 채울수록 실제 연동이 켜지고, 비어 있어도 모의 이벤트로 화면을 확인할 수 있습니다.
테스트: `npm test` (가짜 플랫폼 서버로 연결 · 수집 · 해제까지 확인, 외부 통신 없음)

## 기능
| | |
|---|---|
| 계정 | 연결 · 다시 인증 · 계정 변경 · 연동 해제 (YouTube · 치지직 OAuth). 토큰은 AES-256-GCM 으로 봉해 `data/connections.json` 에만 저장 |
| 수집 | 플랫폼별 수집 시작/중지(연결은 유지), 자동 재연결 · 재인증/할당량 상태 |
| 피드 | 통합 실시간 채팅 + 후원 · 구독 줄(최근 300줄, 메모리), 플랫폼/종류/출처 필터 |
| 로그 | 연결 상태 변경 · 오류 로그 탭 |
| 디버그 | 수신 원문(소켓 · YouTube 채팅 응답 · FLEXTV 수신)을 토큰/키는 가리고 식별자는 일부만 남겨 표시 |

## 실제 연동 vs 모의
- **실제**: 플랫폼 수집기 · FLEXTV 수신기로 들어온 줄 (`REAL`).
- **모의**: 카드의 "모의 이벤트" 또는 자동 생성으로 만든 줄. 피드에 점선 + `MOCK` 표시, 상단 배너, 출처 필터로 구분. 실제 연동 여부를 증명하지 않습니다.

| 플랫폼 | 실제 연동 | 비고 |
|---|---|---|
| YouTube | O (채팅) | OAuth, `liveChatMessages.list` 폴링. 슈퍼챗 미지원. 할당량 주의 |
| 치지직 | O (채팅), 후원은 `CHZZK_DONATION=on` | 후원 구독 경로/필드는 **미확인** → 디버그 화면으로 확인 |
| FLEXTV | 수신기(`POST /event/message`) | OAuth 없음. FLEXTV 본체가 이 PC 로 보내야 도착(본체 설정은 건드리지 않음). 후원 매핑은 추정 |
| 투네이션 | 기본 막음, `TOONATION_ENABLED=on` 시 후원만(비공식 위젯 프로토콜) | **1차 실연결 검증 완료(본인 위젯 · 테스트 후원), 허용 여부 · 장시간 · 유료 후원 미확인** → [docs/SOOP-TOONATION.md](docs/SOOP-TOONATION.md) |
| YouTube 채팅 발송 · 채팅 매니저 | 기본 꺼짐(발송 안 함 · 자동 응답 꺼짐 · 타이머 중지), 공식 API 만 | **가짜 서버 테스트 통과, 실계정 · 테스트 방송 검증 미수행** → [docs/YOUTUBE-CHAT-SEND.md](docs/YOUTUBE-CHAT-SEND.md) |
| SOOP | **막음** | 공식 규격/허용 범위 미확인 |

## 플랫폼 앱 등록
리디렉션 URI: `http://localhost:4173/api/v1/unified-chat/oauth/YOUTUBE/callback`, `.../CHZZK/callback` (포트/출처를 바꾸면 `.env` 의 `PLATFORM_OAUTH_REDIRECT_BASE` 도 같이). 치지직이 localhost 리디렉션을 허용하는지는 확인되지 않았습니다.
집과 회사 PC 는 각각 따로 연결합니다(봉한 토큰은 PC 별 키라 복사해도 열리지 않음). OneDrive 동기화 폴더라 `data/` 와 `.env` 가 동기화될 수 있으니 필요하면 프로젝트를 OneDrive 밖으로 옮기세요.

## 재사용 구조
`src/vendor/` = flextv-livehelper-ver2 `feature/unified-chat`(`VENDOR.json` 에 커밋 기록)의 어댑터 · 이벤트 규격 복사본. 원본은 읽기만 하며, 복사 때 import 확장자만 `.ts` 로 바꿉니다. 갱신: `npm run sync-vendor`. `errors.ts` · `data/*` 는 lab 자리 채움(shim).
`src/lab/` = lab 전용(파일 저장소, 메모리 피드, 마스킹, 서버, 치지직 후원 래퍼, FLEXTV 수신기, 모의). 원본 코드는 고치지 않고 주입 지점(http · connect)만 감쌉니다.

## 보안
127.0.0.1 에만 바인딩, Host · Origin · `X-Lab` 검사, 응답에 비밀값 없음. `/event/message` 를 터널로 열 때는 `FLEXTV_EVENT_TOKEN` 을 설정하세요.
