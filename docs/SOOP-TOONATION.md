# SOOP · 투네이션: 실제 연동 준비 상태

> **투네이션 1차 기술 검증 완료(2026-12-21)**: 비공식 알림 위젯 프로토콜 어댑터(`src/lab/toonation.ts`)가 **본인 테스트 위젯으로 실제 연결 · 테스트 후원 수신 · 통합 피드 출력**까지 확인됐습니다. 다만 외부 서비스 이용 허용 여부는 미확인이라 **기본 비활성(`TOONATION_ENABLED=on` 으로 직접 켠 경우에만 동작)** 을 유지합니다. SOOP 은 그대로 막혀 있습니다.

**SOOP 은 실제 연동 어댑터가 없고, 투네이션은 기본 막음(켜면 비공식 위젯 프로토콜 사용)입니다.** 공식 규격 · 허용 범위를 확인하지 못해 추측 구현을 하지 않았습니다.
막힌 플랫폼은 화면에 "실제 연동 막음"으로 표시되고, 연결 API는 409(`BLOCKED`)로 거절합니다(투네이션은 `TOONATION_ENABLED=on` 이 아니면 같은 방식). 피드 · 필터 · 후원 표시 확인용 **모의 줄(MOCK)** 만 보낼 수 있습니다.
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

## 투네이션 위젯 프로토콜 (비공식 — 1차 실연결 검증 완료, 공식 문서 아님)
공개 구현 2종(nomomo/Twip-Toonation-Afreehp-Parser-Example, outstanding1301/donation-alert-api)을 출발점으로 했으나, **아래 "실제 확인" 항목은 본인 테스트 위젯과 공식 위젯의 실제 통신으로 확인한 것**이고 공개 구현과 다른 부분이 있었습니다.

### 1. 검증 구분 (무엇이 어떻게 확인됐나)
| 구분 | 내용 | 근거 |
|---|---|---|
| **실제 확인** | 위젯 페이지 HTTP 200(text/html, 본문 약 8천 자), `window.payload` 초기화 구문 구조, 파싱 성공 | 본인 위젯 실제 요청(`scripts/toonation-probe.ts`, 실제 앱) |
| **실제 확인** | `wss://ws.toon.at/{payload}` 핸드셰이크 HTTP 101, 초기 설정 메시지(`type: 0`) 수신 | 실제 연결 + 브라우저 DevTools |
| **실제 확인** | 클라이언트 텍스트 `#ping` → 서버 텍스트 `#pong`, 12.0초 안팎 간격(12003~12013ms) 3회 이상, 연결 유지(최대 약 75초) | 실제 연결(프로브 · 앱 진단 로그) |
| **실제 확인** | 테스트 후원 1건(금액 1000) 수신 → 통합 피드에 `TOONATION_CASH` · `test=true` 로 출력, 위젯 키 · payload 비노출 | 실제 앱(임시 데이터 폴더)에서 관찰 |
| 가짜 서버 테스트(`test/lab.test.js`) | 실제 HTML 구조를 본뜬 모의 페이지(값은 가짜)로 파서 · 실패 사유 · 리다이렉트 · 후원 변환 · 중복 · 재연결 · 비밀 비노출 회귀 검증(18개 통과) | **실서버 결과가 아님** |

### 2. 실제 확인된 통신 규격
1. **위젯 페이지**: `https://toon.at/widget/alertbox/{key}`(본인 위젯은 끝에 짧은 숫자 조각이 더 붙은 주소) GET → 200. 리다이렉트는 `toon.at` 안에서만 최대 3회 직접 따라가고, 다른 호스트 · 로그인 페이지로 가면 중단.
2. **payload 위치**: HTML 안의 초기화 구문
   `window.payload = JSON.parse("{\u0022…\u0022payload\u0022:\u0022…\u0022…}"); Object.freeze(window.payload);`
   - 따옴표가 `\u0022` 로 이스케이프된 **JS 문자열 리터럴**이라 공개 구현의 `"payload":"…"` 정규식은 이 페이지에서 일치하지 않는다(= 최초 연결 실패 원인).
   - 리터럴을 해석한 JSON 의 최상위 키: `toonaADAgree`, `filterCode`, `remoteConf`(숫자 설정들), `uid`, **`payload`(영숫자 118자)**, `cm`, `LocaleCode`.
3. **안전한 파싱 방식**(`extractPayload` · `decodeJsStringLiteral`): 정규식으로 `window.payload = JSON.parse("…")` 의 문자열 리터럴만 잘라 `\uXXXX` · `\xNN` · 단순 이스케이프만 직접 해석 → `JSON.parse` → `payload` 문자열 필드(영숫자 8~512자)만 사용. **스크립트를 실행하지 않는다**(eval · new Function · vm 없음). 모르는 이스케이프 · 형식 불일치는 추측하지 않고 단계별 사유로 실패 처리.
4. **소켓**: `wss://ws.toon.at/{payload}` → 101. 첫 메시지는 `type: 0` 초기 설정(conf · token · conf_version 등, **외부 플랫폼 인증 토큰 포함** → 원문을 로그 · 디버그에 싣지 않고 키 이름만 남김, 후원 아님).
5. **heartbeat**: **WebSocket 텍스트 메시지** `#ping` / `#pong` (제어 프레임 아님 — DevTools Messages 는 제어 프레임을 보여 주지 않음). 실측: 클라이언트가 `#ping` 을 보내면 서버가 즉시 `#pong`. 서버가 먼저 `#ping` 을 보내는 경우는 45초 관찰 동안 없었음(그래도 오면 `#pong` 으로 답하도록 구현). 우리 전송 주기는 12초.
6. **후원 메시지**(`code: 101`): `{ test?, code, content: { amount, message, account, name, uid, image, acctype, test_noti, level, tts_*, conf_idx, rec_link, video_info, video_begin, video_length } }`.
   - 테스트 후원: `test` 또는 `content.test_noti` 가 1 → 줄 id 접두 `test-donation:`, 피드에 "테스트 후원" 표시.
   - 금액 `amount` 는 **투네이션 캐시 단위**(`TOONATION_CASH`)로 처리, 원화로 환산하지 않음(환산 여부 미확인).
   - 디버그에는 `uid` · `image` · `tts_link` · `rec_link` · `video_info` 를 "(생략)" 처리.

### 3. 구현 요약
- 주소 보관: 화면 입력 → AES-256-GCM 봉함 → `data/connections.json`. 로그 · 디버그 · 오류 문구에서 경로 키 · payload · 계정 id 를 가림.
- 단계별 진단: 디버그 화면 "진단 · page / redirect / payload / context / socket / heartbeat / error", 오류 문구는 실패 단계별 사유. `scripts/toonation-probe.ts`(환경변수 `TOONATION_WIDGET_URL`, 주소 · payload · 메시지 본문 비출력).
- 중복 방지: 이벤트 고유 id 가 확인되지 않아 `계정(해시) · 금액 · 글(해시) · 수신 초` 로 만든다. `content.uid` 는 의미 미확인이라 사용하지 않는다.
- 기본 비활성: `.env` 의 `TOONATION_ENABLED=on` 을 직접 넣은 경우에만 동작.

## 남은 검토 사항 (미확인 · 미검증)
- [ ] **외부 서비스 이용 허용 여부**: 투네이션 약관에 인증정보 제3자 이용 · 자동 수집 금지 조항이 있고 서면 허용 · 공식 연동 문서는 미확인. 확인 전까지 기본 비활성 유지, 본인 위젯 · 본인 PC 테스트로 한정.
- [ ] **장시간 연결**: 한 번에 최대 약 150초 관찰. 수 시간 유지, 서버의 유휴 종료 규칙(`#ping` 을 못 받으면 끊는지), 공식 위젯 자체의 heartbeat 주기는 미확인. 끊김 후 자동 재연결은 **가짜 서버 테스트로만** 검증.
- [ ] **실제 유료 후원**: 테스트 후원(`test: 1`)만 수신해 봄. 실제 후원의 필드 차이 · 금액 단위(캐시와 원화의 관계) · 익명 · 후원 외 이벤트(code 101 이외, 구독 · 룰렛 등)는 미확인.
- [ ] **중복 방지 개선**: 같은 사람이 같은 금액 · 같은 글을 1초 안에 보내면 한 줄로 합쳐질 수 있음. 이벤트 고유 id 가 확인되면 교체. 재연결 시 서버가 과거 이벤트를 다시 보내는지 미확인.
- [ ] **payload 수명 · 위젯 구조 변경**: payload 가 언제 만료되는지, 페이지 구조가 바뀔 때의 대응(현재는 단계별 사유로 실패 표시, 추측 파싱 없음).
- [ ] 소켓 접속 시 `Origin` 등 헤더 요구 여부: 현재는 헤더 없이 101 성공.

## 신규 도우미 본체에 반영할 때 (이 저장소에서 옮길 파일 · 변경)
이 저장소의 `src/vendor/**` 는 본체에서 가져온 사본이라 **수정하지 않았습니다**. 투네이션은 vendor 바깥(`src/lab/`)에 얹은 것이므로 본체 반영 시 다음을 구분해서 옮깁니다. (허용 여부 확인 전에는 반영하지 않음)
1. **어댑터**: `src/lab/toonation.ts` → 본체 `backend/src/unifiedChat/platforms/` 계열(`collector` 규격). 포함: `extractPayload` · `decodeJsStringLiteral` · `fetchPayload`(리다이렉트 · 진단 trace) · `toonationLineFromMessage` · `describeToonMessage` · `toonationCollector` · `wsConnector`(텍스트 `#ping`).
2. **등록**: 본체 `registry.ts` 의 투네이션 `BLOCKED` 해제와 `providers`(위젯 주소는 OAuth 가 아님: `toonationProvider`) · `collectors` 등록, `LINKABLE_PLATFORMS` 에 포함. 이 저장소에서는 `src/lab/app.ts`(providers · collectors · `connectToonation`)가 그 역할을 하는 예시.
3. **연결 API**: `POST /api/toonation/widget`(위젯 주소 입력 → 봉함 저장 → 수집 시작) — 본체의 platform link 서비스 · 화면 입력 폼. 주소는 `credentialBox` 로 봉해 저장하고 화면 · 로그에 싣지 않음.
4. **의존성**: `ws` 패키지(텍스트 · 핸드셰이크 오류 처리용).
5. **금액 단위 `TOONATION_CASH`**: 본체 `types.ts`(`DonationAmount.unit`) · frontend `AmountUnit`/`consts/unifiedChat.ts` · 후원 라벨(`donationLabel`)에 추가 필요. 이 저장소에서는 `public/app.js` · `src/lab/mock.ts` 에만 반영(vendor 미수정).
6. **테스트 후원 표시**: 본체 `ChatLine` 에는 테스트 표시 필드가 없다. 이 저장소는 줄 id 접두(`test-donation:`)로 식별하고 `feed.ts` 의 `FeedEntry.test` · `app.ts` ingest 에서 플래그를 달았다 → 본체는 `ChatLine` 에 필드를 추가하거나 접두 규칙을 정해야 한다(양쪽 화면 · 팝아웃 · OBS 위젯이 같은 규격이라 한쪽만 바꾸지 말 것).
7. **마스킹**: `mask.ts` · `debugLog.ts` 의 규칙(경로 키 · 긴 토큰 가림)과 `describeToonMessage`(type 0 설정 원문 비노출)를 같은 수준으로 적용. 초기 설정 메시지에 외부 플랫폼 토큰이 있음.
8. **테스트**: `test/lab.test.js` 의 투네이션 3개(실제 HTML 구조 모의 `widgetHtml` 포함)를 본체 테스트로 이식. 실서버 검증은 `scripts/toonation-probe.ts` 로 따로.
9. **기본 비활성**: 본체에서도 환경변수 · 기능 플래그로 기본 off, 약관 확인 전 운영 반영 금지.
