// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/unifiedChat/types.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
/**
 * 통합 채팅 공통 이벤트 규격 (backend). frontend `api/unified-chat/types.ts` · `consts/unifiedChat.ts`와 같은 모양입니다 —
 * 줄(ChatLine)과 소켓 `unichat` payload(ChatEvent)가 화면 · 팝아웃 · OBS 위젯에 그대로 가므로 한쪽만 바꾸지 않습니다.
 * 통합 채팅은 신규 도우미 전용 기능이라 구 도우미와의 호환은 두지 않습니다(docs/unified-chat.md).
 */

import type { Availability, CollectState, ConnectionState, PlatformAuth, PlatformEventKind } from "../platforms/registry.ts";

/** 신규 도우미가 아는 플랫폼 5개. 연결 방식 · 준비 상태는 platforms/registry.ts */
export const PLATFORMS = ["FLEXTV", "YOUTUBE", "CHZZK", "SOOP", "TOONATION"] as const;
export type Platform = (typeof PLATFORMS)[number];

export type ChatAuthorRole = "OWNER" | "MODERATOR" | "MEMBER";

/** 줄이 통합 채팅창에서 빠진 까닭. 1차는 MANUAL(우리 화면에서만 숨김)만 만듭니다 — DELETED · BANNED는 플랫폼 삭제 · 차단(2차) */
export type ChatHidden = "MANUAL" | "DELETED" | "BANNED";

/**
 * 줄의 종류. 없으면 CHAT(1차 줄과 같음). 후원 · 구독은 같은 줄 규격에 종류만 달리 싣습니다 — 저장 · 소켓 · 화면 · 팝아웃 · OBS 위젯이 한 가지 모양만 알면 되게.
 * 외부 플랫폼의 후원 · 구독은 **통합 채팅의 표시용**이라 FLEXTV 후원 정산 · 이벤트 집계 · 후원 알림 채널로 보내지 않습니다(docs/platform-connections.md 4절).
 */
export type ChatLineKind = "CHAT" | "DONATION" | "SUBSCRIPTION";

/** 후원 금액: 그 플랫폼의 단위 그대로 서로 바꿔 세지 않는다. unit은 ISO 통화 코드 또는 `CHZZK_CHEESE` · `SOOP_BALLOON` (frontend 후원 연동의 AmountUnit과 같은 값) */
export type DonationAmount = { value: number; unit: string };

export type ChatLine = {
  /** `${platform}:${externalMessageId}` — 플랫폼을 넘어 하나뿐인 id. 같은 줄이 두 번 와도 한 번만 남깁니다 */
  id: string;
  platform: Platform;
  externalMessageId: string;
  author: { id: string; name: string; roles: ChatAuthorRole[] };
  /** 채팅은 글, 후원은 후원 메시지(없을 수 있어 빈 글), 구독은 빈 글 */
  text: string;
  /** 종류. 없으면 CHAT */
  kind?: ChatLineKind;
  /** kind가 DONATION일 때 */
  donation?: DonationAmount;
  /** kind가 SUBSCRIPTION일 때(누적 개월 수를 모르면 null) */
  subscription?: { months: number | null };
  /** 도우미가 받은 시각(ms) */
  at: number;
  /** FLEXTV가 가져온 유튜브 채팅(FLEXTV 유튜브 채팅 가져오기 경로로 들어온 줄) */
  viaYoutube?: boolean;
  from?: "studio" | "bot";
  hidden: ChatHidden | null;
};

/** 소켓 `unichat`이 싣는 것 */
export type ChatEvent =
  | { kind: "line"; line: ChatLine }
  | { kind: "hide"; ids: string[]; hidden: boolean }
  | { kind: "remove"; ids: string[]; reason: "DELETED" | "BANNED"; author?: { platform: Platform; id: string } };

export type ModerationAction = "HIDE" | "UNHIDE" | "DELETE" | "BAN";

export type ModerationEntry = {
  at: number;
  action: ModerationAction;
  platform: Platform;
  target: string;
  detail: string;
  /** null = 방송자. 매니저 링크는 2차 */
  by: string | null;
};

export type ChatPlatformState = {
  platform: Platform;
  connected: boolean;
  channel: { title: string; handle: string } | null;
  canRead: boolean;
  canSend: boolean;
  canDelete: boolean;
  canBan: boolean;
  unverified: boolean;
  dev: boolean;
  /** 연결 방식(계정 로그인 · OAuth · 위젯 주소) */
  auth: PlatformAuth;
  /** 지금 받는 이벤트 · 설계만 한 이벤트 */
  events: PlatformEventKind[];
  plannedEvents: PlatformEventKind[];
  /** 이 서버에서 지금 연결할 수 있는가(ACTIVE · 앱 정보 없음 · 확인되지 않아 막아 둠) */
  availability: Availability;
  /** 연결(계정) 상태. 연결 안 됨은 null. `connected`는 "계정이 이어져 있다"는 뜻이고 수집이 돌고 있는지는 `collect.state` */
  connection: ConnectionState | null;
  /** 수집 상태(연결과 분리). 연결 안 됨은 null */
  collect: { enabled: boolean; state: CollectState; error: string | null } | null;
};

/** 회원마다 남기는 최근 줄 수 (docs/unified-chat.md) */
export const FEED_MAX = 300;
/** 방송자 화면이 보는 관리 기록 수 */
export const LOG_SHOWN = 30;
/** 저장하는 관리 기록 수 */
export const LOG_KEPT = 100;
/** 줄 한 개의 글자 수 한도 (플랫폼 글자 수 한도보다 넉넉하게. 넘으면 자름) */
export const LINE_TEXT_MAX = 500;
