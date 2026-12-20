# SOOP · 투네이션: 실제 연동 준비 상태

> **투네이션 갱신**: 비공식 알림 위젯 프로토콜 어댑터(`src/lab/toonation.ts`)를 추가했습니다. `TOONATION_ENABLED=on` 으로 직접 켠 경우에만 동작하고, **실제 연결 결과는 아직 확인되지 않았습니다**(아래 "투네이션 위젯 프로토콜"). SOOP 은 그대로 막혀 있습니다.

**두 플랫폼 모두 실제 연동 어댑터가 없습니다.** 공식 규격 · 허용 범위를 확인하지 못해 추측 구현을 하지 않았습니다.
화면에서는 "실제 연동 막음"으로 표시되고, 연결 API는 409(`BLOCKED`)로 거절합니다. 피드 · 필터 · 후원 표시 확인용 **모의 줄(MOCK)** 만 보낼 수 있습니다.
근거: 원본 `flextv-livehelper-ver2` `docs/unified-chat-platforms.md`(SOOP 개발자 사이트 본문 미확인, 투네이션 이용약관 2026-12-07 조사). 이후 새로 확인한 것은 없습니다.

## 켜기 전에 확인할 것 (확인 후 이 목록을 채우고 어댑터 작성)
### SOOP
- [ ] 공식 문서에 채팅 · 후원(별풍선) 이벤트 API/SDK 와 scope 가 있는가
- [ ] 인증 방식(OAuth 여부), 토큰 수명 · 갱신 · 철회, 리디렉션 URI 에 `http://localhost:{PORT}` 허용 여부
- [ ] 앱 등록 · 심사 · 이용약관상 허용 범위
- [ ] 후원 이벤트 필드(금액 단위 `SOOP_BALLOON`, 이벤트 id 유무)
### 투네이션
- [ ] 투네이션의 **서면 허용 또는 공식 연동 문서**(알림 위젯 주소를 제3자 앱이 쓰는 것). 약관에는 인증정보 제3자 이용 · 자동 수집 금지 조항이 있음
- [ ] 소켓 연결 · 인증 방식과 후원 이벤트 구조를 공식 근거로 확인(비공식 프로토콜 추측 · 인증 우회 금지)
- [ ] 위젯 키는 `credentialBox` 로 봉해 저장, 화면 · 로그 노출 금지

## 꽂는 자리 (`src/lab/blocked.ts` 의 `BLOCKED_SLOTS`)
- `src/lab/adapters/{soop,toonation}.ts` 에 원본과 같은 `OAuthProvider`(SOOP) / `Collector` 를 만들고
- `src/lab/app.ts` 의 `providers` · `collectors` 에 등록, `requireLinkable` 의 차단 해제.
- 줄은 `ChatLine`(후원은 `kind: "DONATION"`, `donation.unit`)로만 `sink` 에 넣으면 피드 · 필터 · 디버그가 그대로 동작합니다.
- `.env.example` 의 `SOOP_*` · `TOONATION_*` 는 자리 예약이며 **현재 코드가 읽지 않습니다.**

## 투네이션 위젯 프로토콜 (비공식, 공개 구현 기준 — 실연결로 확인 전)
공개 구현 2종(nomomo/Twip-Toonation-Afreehp-Parser-Example, outstanding1301/donation-alert-api)에서 읽은 구조이며 투네이션의 공식 문서가 아닙니다.
1. 본인 위젯 페이지(`https://toon.at/widget/…`) HTML 에서 `"payload":"…"` 값을 읽는다
2. `wss://ws.toon.at/{payload}` 연결 (옛 구현은 `wss://toon.at:8071/{payload}`, 2024-05 변경 기록 있음)
3. 약 12초마다 ping 프레임(`#ping`), 응답이 없으면 끊고 재연결
4. JSON `{code, content}`: code 101 = 후원, `content.account / name / amount / message`. 그 밖의 code 는 줄로 만들지 않고 디버그에만 남김
- 주소 보관: 화면 입력 → AES-256-GCM 봉함 → data/connections.json. 로그 · 디버그 · 오류 문구에서 가림(경로 키, payload, 계정 id).
- 약관: 인증정보 제3자 이용 · 자동 수집 금지 조항이 있어 서면 허용은 여전히 미확인입니다. 본인 위젯 주소를 본인 PC 에서만 쓰는 테스트로 한정하세요.
- 미확인: 현재 서버 호환 여부, 필드 이름, 테스트 알림과 실제 후원의 구분(디버그 원문의 키로 확인), 금액 단위(KRW 가정).
