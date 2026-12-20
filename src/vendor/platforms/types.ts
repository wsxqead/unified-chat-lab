// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/types.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import type { Platform } from "../unifiedChat/types.ts";

/**
 * 통합 채팅 외부 플랫폼 연결 (신규 도우미 전용, docs/unified-chat-platforms.md).
 * 독립 수집이 가능한 플랫폼만 여기 있습니다 — YouTube · 치지직(공식 OAuth API). SOOP · 투네이션은 공식 접근 방식을 확인하지 못해 만들지 않았습니다.
 */
/** (레지스트리 registry.ts에 5개 플랫폼의 연결 방식 · 준비 상태가 있습니다) */
export const LINKABLE_PLATFORMS = ["YOUTUBE", "CHZZK"] as const satisfies readonly Platform[];
export type LinkablePlatform = (typeof LINKABLE_PLATFORMS)[number];
export const isLinkable = (value: unknown): value is LinkablePlatform => typeof value === "string" && (LINKABLE_PLATFORMS as readonly string[]).includes(value);

export type LinkStatus = "CONNECTING" | "CONNECTED" | "RECONNECTING" | "ERROR" | "REAUTH" | "QUOTA";
export const LINK_STATUSES: readonly LinkStatus[] = ["CONNECTING", "CONNECTED", "RECONNECTING", "ERROR", "REAUTH", "QUOTA"];

export type PlatformConnection = {
  memberUid: string;
  memberMid: string;
  platform: LinkablePlatform;
  channelId: string;
  channelTitle: string;
  /** 봉한 토큰(credentialBox). 화면 · 로그에 내보내지 않습니다 */
  secretEnc: string;
  status: LinkStatus;
  /** 수집 켜짐. 꺼도 연결(계정 · 봉한 토큰)은 그대로 둡니다 (0008) */
  collectEnabled: boolean;
  lastError: string | null;
};

/** 봉하기 전 토큰 묶음. expiresAt은 access token이 끝나는 시각(ms) */
export type PlatformCredentials = { accessToken: string; refreshToken: string; expiresAt: number; scope: string };

export type HttpFn = (url: string, init?: RequestInit) => Promise<Response>;

/** 토큰이 더 이상 쓸 수 없어 방송자가 다시 연결해야 하는 경우(동의 철회 · refresh 만료). 다시 시도하지 않습니다 */
export class ReauthRequiredError extends Error {
  constructor(message = "플랫폼 연결이 풀렸어요. 다시 연결해 주세요.") {
    super(message);
    this.name = "ReauthRequiredError";
  }
}

/** 플랫폼 할당량을 다 써서 오늘은 더 받을 수 없는 경우 */
export class QuotaExceededError extends Error {
  constructor(message = "플랫폼 할당량이 소진되어 잠시 수집을 멈췄어요.") {
    super(message);
    this.name = "QuotaExceededError";
  }
}
