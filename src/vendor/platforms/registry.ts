// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/registry.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { PLATFORMS, type Platform } from "../unifiedChat/types.ts";
import type { LinkablePlatform, PlatformConnection } from "./types.ts";

/**
 * 플랫폼 레지스트리: 신규 도우미가 아는 플랫폼 5개(FLEXTV · YouTube · 치지직 · SOOP · 투네이션)의 "연결 방식 · 받을 수 있는 이벤트 · 지금 켤 수 있는가"를
 * 한 곳에 적습니다. 연결 화면 · 연결 API · 수집 관리자가 모두 이 표를 보고, 통합 채팅 전용이 아니라 후원 · TTS · 방송 통계 같은 다른 기능도 같은 연결을 씁니다
 * (docs/platform-connections.md).
 * - 연결 방식(auth): ACCOUNT = FLEXTV 로그인 계정(연결할 것 없음) · OAUTH = 제공자 동의 화면 · WIDGET_URL = 방송자가 발급받은 알림 위젯 주소를 넣는 방식.
 * - 이벤트(events): 지금 실제로 받는 것. planned는 설계만 해 둔 것으로, 외부 규격 · 허용 범위가 확인되기 전에는 받지 않습니다.
 * - 상태(readiness): IMPLEMENTED = 수집기가 있음(서버에 앱 정보가 있어야 켜짐) · BLOCKED = 확인되지 않은 외부 규격 · 허용 범위 때문에 **켜지 않음**.
 *   BLOCKED 플랫폼은 화면에 비활성으로만 보이고 연결 API도 거절합니다. 확인되지 않은 규격을 정상 연동처럼 보이게 하지 않습니다.
 */
export type PlatformAuth = "ACCOUNT" | "OAUTH" | "WIDGET_URL";
export type PlatformEventKind = "CHAT" | "DONATION" | "SUBSCRIPTION";
export type Readiness = "BUILT_IN" | "IMPLEMENTED" | "BLOCKED";

export type PlatformSpec = {
  platform: Platform;
  auth: PlatformAuth;
  readiness: Readiness;
  /** 지금 받는 이벤트 */
  events: readonly PlatformEventKind[];
  /** 설계만 한 이벤트(켜기 전에 확인할 것이 남음) */
  planned: readonly PlatformEventKind[];
  /** 연결 해제 때 제공자에 토큰 폐기를 요청할 수 있는가 */
  revocable: boolean;
  /** BLOCKED일 때 화면에 보일 까닭(방송자용 짧은 문구) */
  blockedReason: string | null;
  /** 켜기 전에 확인해야 하는 것(개발자용, 문서 · 상태판용) */
  prerequisites: readonly string[];
};

export const PLATFORM_SPECS: Readonly<Record<Platform, PlatformSpec>> = {
  FLEXTV: { platform: "FLEXTV", auth: "ACCOUNT", readiness: "BUILT_IN", events: ["CHAT"], planned: [], revocable: false, blockedReason: null, prerequisites: [] },
  YOUTUBE: {
    platform: "YOUTUBE",
    auth: "OAUTH",
    readiness: "IMPLEMENTED",
    events: ["CHAT"],
    planned: ["DONATION"],
    revocable: true,
    blockedReason: null,
    prerequisites: ["슈퍼챗은 FLEXTV 본체 경유 후원과 겹치는지 확인한 뒤에 받는다", "하루 할당량 확장(API Compliance Audit)"]
  },
  CHZZK: {
    platform: "CHZZK",
    auth: "OAUTH",
    readiness: "IMPLEMENTED",
    events: ["CHAT"],
    planned: ["DONATION", "SUBSCRIPTION"],
    revocable: true,
    blockedReason: null,
    prerequisites: ["후원 조회 · 구독 조회 scope를 앱에 추가하고 이벤트 payload를 실제 방송으로 확인한다"]
  },
  SOOP: {
    platform: "SOOP",
    auth: "OAUTH",
    readiness: "BLOCKED",
    events: [],
    planned: ["CHAT", "DONATION"],
    revocable: false,
    blockedReason: "공식 연동 방식을 확인하고 있어요.",
    prerequisites: [
      "공식 개발자 사이트(SDK · OAuth 문서)에서 채팅 · 후원(별풍선) 이벤트와 scope가 있는지 확인",
      "앱 등록 후 Client ID/Secret 발급, 리디렉션 URI 허용 여부, 심사 필요 여부 확인",
      "이용약관의 허용 범위 확인",
      "OAuthProvider(authUrl · exchange · refresh · channel · revoke)와 Collector를 이 모듈 경계 안에 추가"
    ]
  },
  TOONATION: {
    platform: "TOONATION",
    auth: "WIDGET_URL",
    readiness: "BLOCKED",
    events: [],
    planned: ["DONATION"],
    revocable: false,
    blockedReason: "서비스 이용 허용 범위를 확인한 뒤에 열 수 있어요.",
    prerequisites: [
      "투네이션의 서면 허용 또는 공식 연동 문서(알림 위젯 주소를 제3자 앱이 쓰는 것이 허용되는지)",
      "소켓 연결 · 인증 방식과 후원 이벤트 데이터 구조 확인(인증 우회 없이)",
      "위젯 주소 키를 봉해(secret_enc) 회원별로 저장, 화면 · 로그에는 내보내지 않음",
      "후원은 통합 채팅의 DONATION 줄로만 보이고 FLEXTV 정산 · 이벤트 집계에는 넣지 않음"
    ]
  }
};

export const specOf = (platform: Platform): PlatformSpec => PLATFORM_SPECS[platform];
export const ALL_PLATFORMS: readonly Platform[] = PLATFORMS;

/** 이 서버에서 지금 연결할 수 있는가: 수집기가 있고(IMPLEMENTED) 앱 정보(자격증명)가 서버에 설정돼 있어야 함 */
export type Availability = { state: "ACTIVE" | "NOT_CONFIGURED" | "BLOCKED"; reason: string | null };
export function availabilityOf(platform: Platform, linkable: readonly Platform[]): Availability {
  const spec = specOf(platform);
  if (spec.readiness === "BUILT_IN") return { state: "ACTIVE", reason: null };
  if (spec.readiness === "BLOCKED") return { state: "BLOCKED", reason: spec.blockedReason };
  return linkable.includes(platform) ? { state: "ACTIVE", reason: null } : { state: "NOT_CONFIGURED", reason: "이 서버에 앱 정보가 설정되지 않았어요." };
}

/** 연결(계정이 이어져 있나)과 수집(돌고 있나)을 나눠 말한다. DB의 status 하나에서 이끌어 냅니다 */
export type ConnectionState = "LINKED" | "REAUTH_REQUIRED";
export type CollectState = "OFF" | "STARTING" | "RUNNING" | "RETRYING" | "QUOTA" | "ERROR" | "BLOCKED";
export type ConnectionView = {
  platform: LinkablePlatform;
  connection: ConnectionState;
  account: { title: string; handle: string };
  collect: { enabled: boolean; state: CollectState; error: string | null };
};

const COLLECT_OF: Record<PlatformConnection["status"], CollectState> = { CONNECTING: "STARTING", CONNECTED: "RUNNING", RECONNECTING: "RETRYING", ERROR: "ERROR", REAUTH: "BLOCKED", QUOTA: "QUOTA" };

export function viewOf(c: PlatformConnection): ConnectionView {
  const reauth = c.status === "REAUTH";
  return {
    platform: c.platform,
    connection: reauth ? "REAUTH_REQUIRED" : "LINKED",
    account: { title: c.channelTitle, handle: c.channelId },
    // 수집을 꺼 두었으면 상태에 남은 값(마지막 수집 결과)과 상관없이 OFF. 다시 인증이 필요하면 켜 두었어도 BLOCKED
    collect: { enabled: c.collectEnabled, state: !c.collectEnabled ? "OFF" : COLLECT_OF[c.status], error: c.collectEnabled ? c.lastError : null }
  };
}
