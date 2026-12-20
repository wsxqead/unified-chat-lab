// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/providers.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { QuotaExceededError, ReauthRequiredError, type HttpFn, type LinkablePlatform, type PlatformCredentials } from "./types.ts";

/**
 * OAuth 제공자 (공식 문서 기준, 2026-12-18 확인).
 * - YouTube: https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps (scope youtube.readonly, access_type=offline)
 * - 치지직: https://chzzk.gitbook.io/chzzk/chzzk-api/authorization (Access Token 1일 · Refresh Token 30일 일회용)
 * 응답 본문 · 토큰은 오류 문구에 넣지 않습니다. 모든 요청은 시간 제한이 있습니다(http 주입).
 */
export type AppCredentials = { clientId: string; clientSecret: string };

export type ProviderChannel = { channelId: string; channelTitle: string };

export type OAuthProvider = {
  platform: LinkablePlatform;
  authUrl(state: string, redirectUri: string): string;
  exchange(code: string, state: string, redirectUri: string, now: number): Promise<PlatformCredentials>;
  refresh(refreshToken: string, now: number): Promise<PlatformCredentials>;
  channel(accessToken: string): Promise<ProviderChannel>;
  revoke(credentials: PlatformCredentials): Promise<void>;
};

export const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
export const YOUTUBE_API = "https://youtube.googleapis.com/youtube/v3";
const CHZZK_INTERLOCK = "https://chzzk.naver.com/account-interlock";
export const CHZZK_API = "https://openapi.chzzk.naver.com";

const form = (values: Record<string, string>): string => new URLSearchParams(values).toString();
const asRecord = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const readJson = async (res: Response): Promise<Record<string, unknown>> => asRecord(await res.json().catch(() => ({})));

export function googleProvider(app: AppCredentials, http: HttpFn): OAuthProvider {
  const tokenCall = async (values: Record<string, string>): Promise<Record<string, unknown>> => {
    const res = await http(GOOGLE_TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form({ ...values, client_id: app.clientId, client_secret: app.clientSecret }) });
    const body = await readJson(res);
    if (res.status === 400 && (body.error === "invalid_grant" || body.error === "invalid_request")) throw new ReauthRequiredError();
    if (!res.ok) throw new Error(`google token endpoint ${res.status}`);
    return body;
  };
  return {
    platform: "YOUTUBE",
    authUrl: (state, redirectUri) => `${GOOGLE_AUTH}?${form({ client_id: app.clientId, redirect_uri: redirectUri, response_type: "code", scope: YOUTUBE_SCOPE, access_type: "offline", prompt: "consent", state })}`,
    async exchange(code, _state, redirectUri, now) {
      const b = await tokenCall({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
      const refreshToken = str(b.refresh_token);
      if (!str(b.access_token) || !refreshToken) throw new Error("google did not return a refresh token");
      return { accessToken: str(b.access_token), refreshToken, expiresAt: now + Number(b.expires_in ?? 3600) * 1000, scope: str(b.scope) };
    },
    async refresh(refreshToken, now) {
      const b = await tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken });
      if (!str(b.access_token)) throw new Error("google refresh returned no access token");
      return { accessToken: str(b.access_token), refreshToken, expiresAt: now + Number(b.expires_in ?? 3600) * 1000, scope: str(b.scope) };
    },
    async channel(accessToken) {
      const res = await http(`${YOUTUBE_API}/channels?part=snippet&mine=true`, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw new Error(`youtube channels ${res.status}`);
      const item = asRecord(((await readJson(res)).items as unknown[] | undefined)?.[0]);
      const channelId = str(item.id);
      if (!channelId) throw new Error("이 구글 계정에는 YouTube 채널이 없어요.");
      return { channelId, channelTitle: str(asRecord(item.snippet).title) || channelId };
    },
    async revoke(credentials) {
      // 앱 정책: 연결을 끊으면 토큰을 즉시 폐기. 실패해도 우리 쪽 토큰은 지운다(호출한 쪽이 catch)
      await http(GOOGLE_REVOKE, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form({ token: credentials.refreshToken }) });
    }
  };
}

export function chzzkProvider(app: AppCredentials, http: HttpFn): OAuthProvider {
  const tokenCall = async (body: Record<string, string>, path = "/auth/v1/token"): Promise<Record<string, unknown>> => {
    const res = await http(`${CHZZK_API}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, clientId: app.clientId, clientSecret: app.clientSecret }) });
    const envelope = await readJson(res);
    if (res.status === 401 || res.status === 400 || (typeof envelope.code === "number" && envelope.code >= 400 && envelope.code < 500)) throw new ReauthRequiredError();
    if (!res.ok) throw new Error(`chzzk token endpoint ${res.status}`);
    return asRecord(envelope.content);
  };
  const credentialsOf = (c: Record<string, unknown>, now: number, scope: string): PlatformCredentials => {
    if (!str(c.accessToken) || !str(c.refreshToken)) throw new Error("chzzk token response is incomplete");
    return { accessToken: str(c.accessToken), refreshToken: str(c.refreshToken), expiresAt: now + Number(c.expiresIn ?? 86400) * 1000, scope: str(c.scope) || scope };
  };
  return {
    platform: "CHZZK",
    authUrl: (state, redirectUri) => `${CHZZK_INTERLOCK}?${form({ clientId: app.clientId, redirectUri, state })}`,
    async exchange(code, state, _redirectUri, now) {
      return credentialsOf(await tokenCall({ grantType: "authorization_code", code, state }), now, "");
    },
    async refresh(refreshToken, now) {
      // Refresh Token은 일회용이라 응답의 새 값을 반드시 저장해야 합니다(호출한 쪽: tokenSource)
      return credentialsOf(await tokenCall({ grantType: "refresh_token", refreshToken }), now, "");
    },
    async channel(accessToken) {
      const res = await http(`${CHZZK_API}/open/v1/users/me`, { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } });
      if (!res.ok) throw new Error(`chzzk users/me ${res.status}`);
      const c = asRecord((await readJson(res)).content);
      const channelId = str(c.channelId);
      if (!channelId) throw new Error("chzzk channel id missing");
      return { channelId, channelTitle: str(c.channelName) || channelId };
    },
    async revoke(credentials) {
      await tokenCall({ token: credentials.refreshToken, tokenTypeHint: "refresh_token" }, "/auth/v1/token/revoke");
    }
  };
}

/** 할당량 오류(HTTP 403 quotaExceeded 등)를 QuotaExceededError로 */
export const isQuotaReason = (reason: string): boolean => reason === "quotaExceeded" || reason === "dailyLimitExceeded" || reason === "rateLimitExceeded";
export { QuotaExceededError };
