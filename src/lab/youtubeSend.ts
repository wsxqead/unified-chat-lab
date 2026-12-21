import { withTimeout } from "../vendor/platforms/collector.ts";
import { YOUTUBE_API } from "../vendor/platforms/providers.ts";
import type { QuotaGuard } from "../vendor/platforms/runtime.ts";
import type { TokenSource } from "../vendor/platforms/tokenSource.ts";
import { ReauthRequiredError, type HttpFn } from "../vendor/platforms/types.ts";
import { COST } from "./youtubeUsage.ts";

/**
 * YouTube 채팅 발송 — 공식 Data API `liveChatMessages.insert` (OAuth, 방송자 본인 채널 명의).
 * 필요한 scope: `youtube.force-ssl`(또는 `youtube`). 기존 연결은 `youtube.readonly` 라 발송이 403 `insufficientPermissions` 로 막히므로 추가 동의가 필요하다.
 * 메시지 길이 한도 200자(공식 문서). 호출 비용 20 units(공식 determine_quota_cost 표 확인 — 실제 사용량은 Cloud Console 과 대조 필요).
 * 인증 우회 · 쿠키/세션 추출은 하지 않는다(비공식 방식은 구현하지 않음 — docs/YOUTUBE-CHAT-SEND.md).
 */
export const YOUTUBE_SEND_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
export const CHAT_TEXT_MAX = 200;
const SEND_SCOPES = new Set([YOUTUBE_SEND_SCOPE, "https://www.googleapis.com/auth/youtube"]);

export const hasSendScope = (scope: string): boolean => scope.split(/\s+/).some((s) => SEND_SCOPES.has(s));

export type SendFailure = "TEXT_INVALID" | "NO_CONNECTION" | "NO_SCOPE" | "NO_LIVE_CHAT" | "QUOTA_BUDGET" | "QUOTA_API" | "AUTH" | "RATE_LIMIT" | "CHAT_ENDED" | "FORBIDDEN" | "API_ERROR" | "NETWORK";
export type SendResult = { ok: true; status: number; id: string | null; units: number } | { ok: false; status: number; code: SendFailure; reason: string; message: string; units: number };

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** HTTP 상태 + Google 오류 본문 → 실패 분류. reason · message 는 Google 오류 본문의 것(토큰 · 헤더는 싣지 않음) */
export function classifySendError(status: number, body: unknown): { code: SendFailure; reason: string; message: string } {
  const err = rec(rec(body).error);
  const first = rec(Array.isArray(err.errors) ? err.errors[0] : undefined);
  const reason = text(first.reason) || text(err.status) || "unknown";
  const message = Array.from(text(err.message)).slice(0, 160).join("");
  const code: SendFailure =
    status === 401 ? "AUTH"
    : ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason) ? "NO_SCOPE"
    : ["quotaExceeded", "dailyLimitExceeded"].includes(reason) ? "QUOTA_API"
    : ["rateLimitExceeded", "userRateLimitExceeded"].includes(reason) ? "RATE_LIMIT"
    : ["liveChatEnded", "liveChatDisabled", "liveChatNotFound"].includes(reason) || status === 404 ? "CHAT_ENDED"
    : status === 403 ? "FORBIDDEN"
    : "API_ERROR";
  return { code, reason, message };
}

export function createYoutubeSender(deps: { tokens: () => TokenSource; http: HttpFn; quota: QuotaGuard; liveChatId: () => string | null; hasConnection: () => Promise<boolean> }) {
  const fail = (code: SendFailure, status: number, reason: string, message: string, units = 0): SendResult => ({ ok: false, status, code, reason, message, units });
  return {
    /** 지금 저장된 토큰이 발송 권한을 갖는지(요청마다 저장소에서 다시 읽는다 — 추가 동의 직후 반영) */
    async scopeStatus(): Promise<{ connected: boolean; scopes: string[]; canSend: boolean }> {
      if (!(await deps.hasConnection())) return { connected: false, scopes: [], canSend: false };
      try {
        const c = await deps.tokens().credentials();
        return { connected: true, scopes: c.scope.split(/\s+/).filter(Boolean).map((s) => s.replace("https://www.googleapis.com/auth/", "")), canSend: hasSendScope(c.scope) };
      } catch {
        return { connected: true, scopes: [], canSend: false };
      }
    },
    async send(raw: string, signal: AbortSignal = AbortSignal.timeout(20_000)): Promise<SendResult> {
      const msg = raw.trim();
      const length = Array.from(msg).length;
      if (length === 0 || length > CHAT_TEXT_MAX) return fail("TEXT_INVALID", 0, "textInvalid", `메시지는 1~${CHAT_TEXT_MAX}자여야 해요(현재 ${length}자).`);
      if (!(await deps.hasConnection())) return fail("NO_CONNECTION", 0, "noConnection", "연결된 YouTube 계정이 없어요.");
      let accessToken: string;
      let scope: string;
      try {
        const c = await deps.tokens().credentials();
        accessToken = c.accessToken;
        scope = c.scope;
      } catch (error) {
        return fail("AUTH", 401, error instanceof ReauthRequiredError ? "reauthRequired" : "tokenError", "토큰을 쓸 수 없어요. YouTube 를 다시 연결해 주세요.");
      }
      if (!hasSendScope(scope)) return fail("NO_SCOPE", 0, "scopeMissing", "발송 권한(youtube.force-ssl)이 아직 동의되지 않았어요. '발송 권한 추가 동의'를 진행하세요.");
      const liveChatId = deps.liveChatId();
      if (!liveChatId) return fail("NO_LIVE_CHAT", 0, "noLiveChat", "진행 중인 방송의 채팅을 아직 찾지 못했어요(방송 시작 · 수집 중 상태 확인).");
      if (!(await deps.quota.take(COST.CHAT_INSERT))) return fail("QUOTA_BUDGET", 0, "budgetExceeded", "lab 할당량 예산을 넘겨 보내지 않았어요(YOUTUBE_QUOTA_BUDGET).");
      let res: Response;
      try {
        res = await deps.http(`${YOUTUBE_API}/liveChat/messages?part=snippet`, {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ snippet: { liveChatId, type: "textMessageEvent", textMessageDetails: { messageText: msg } } }),
          signal: withTimeout(signal)
        });
      } catch (error) {
        return fail("NETWORK", 0, error instanceof Error ? error.name : "error", "YouTube 서버에 연결하지 못했어요.", COST.CHAT_INSERT);
      }
      const body = await res.json().catch(() => ({}));
      if (res.ok) return { ok: true, status: res.status, id: text(rec(body).id) || null, units: COST.CHAT_INSERT };
      const c = classifySendError(res.status, body);
      return fail(c.code, res.status, c.reason, c.message, COST.CHAT_INSERT);
    }
  };
}
export type YoutubeSender = ReturnType<typeof createYoutubeSender>;
