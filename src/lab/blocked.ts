/**
 * SOOP · 투네이션 — **실제 연동을 아직 켜지 않은** 자리. 공식 규격 · 허용 범위가 확인되지 않아 어댑터를 만들지 않았고, 연결 요청은 서버가 거절(409)합니다.
 * 이 파일은 "무엇이 확인되면 어디에 무엇을 꽂는가"를 코드로 고정해 둔 것이며 네트워크 호출이 하나도 없습니다.
 * 추측으로 채우지 않기 위해 URL · 필드 이름 · 토큰 형식은 일부러 비워 두었습니다(docs/SOOP-TOONATION.md 의 체크리스트가 채워진 뒤에 작성).
 */
export type BlockedSlot = {
  platform: "SOOP" | "TOONATION";
  /** 화면에 보일 짧은 까닭 */
  reason: string;
  /** 꽂을 자리: 어떤 모듈을 만들어 어디에 등록하는가 */
  plug: string[];
  /** 확인되기 전까지 읽지 않는 .env 키(.env.example 에 주석으로만 있음) */
  reservedEnv: string[];
  verified: false;
};

export const BLOCKED_SLOTS: Record<"SOOP" | "TOONATION", BlockedSlot> = {
  SOOP: {
    platform: "SOOP",
    reason: "공식 채팅·후원 API, 인증 방식, 약관을 확인하지 못해 막아 둠",
    plug: [
      "src/lab/adapters/soop.ts: OAuthProvider(authUrl · exchange · refresh · channel · revoke) — 공식 문서 확인 뒤",
      "src/lab/adapters/soop.ts: Collector(env) — 채팅 · 후원(별풍선, 단위 SOOP_BALLOON) 이벤트를 ChatLine 으로",
      "app.ts: providers · collectors 맵에 등록, vendor registry 의 readiness 를 IMPLEMENTED 로(원본은 BLOCKED)"
    ],
    reservedEnv: ["SOOP_CLIENT_ID", "SOOP_CLIENT_SECRET"],
    verified: false
  },
  TOONATION: {
    platform: "TOONATION",
    reason: "서비스 이용약관이 인증정보의 제3자 이용 · 자동 수집을 금지하고, 소켓 규격이 공식 확인되지 않아 막아 둠",
    plug: [
      "src/lab/adapters/toonation.ts: Collector(env) — 위젯 주소(키) 기반. 투네이션의 서면 허용 또는 공식 연동 문서가 있어야 시작",
      "키는 credentialBox 로 봉해 저장, 화면 · 로그에 노출 금지(마스킹)",
      "후원은 DONATION 줄로만 표시(정산 · 집계 연동 없음)"
    ],
    reservedEnv: ["TOONATION_WIDGET_KEY"],
    verified: false
  }
};

export const isBlockedPlatform = (p: string): p is "SOOP" | "TOONATION" => p === "SOOP" || p === "TOONATION";
