import type { Collector, CollectorEnv } from "../vendor/platforms/collector.ts";
import { youtubeCollector } from "../vendor/platforms/youtube.ts";

/**
 * YouTube 수집기 보정 — 원본 youtubeCollector 는 그대로 쓰고 http 주입 지점만 감싼다.
 * 1) `liveBroadcasts.list` 의 필터(broadcastStatus · id · mine)는 **하나만** 쓸 수 있는데 원본은 `broadcastStatus=active&mine=true` 를 같이 보내 HTTP 400 이 난다.
 *    → `mine` 을 뺀다. 인증된 방송자 본인의 진행 중 방송만 `broadcastStatus=active` 로 조회된다.
 * 2) 방송이 없는 것은 오류가 아니라 "방송 대기". 라이브 스트리밍을 쓸 수 없는 채널(403 liveStreamingNotEnabled)도 재연결 반복 대신 대기로 둔다(까닭은 로그에 남김).
 * 3) 그 밖의 실패는 API 오류 reason · message 를 로그에 남긴다(요청 주소 · 토큰 · 헤더는 싣지 않음).
 * 확인 근거: YouTube Data API liveBroadcasts.list 문서의 "filters(exactly one)" 규칙. 실제 계정으로의 재검증은 필요하다.
 */
export const WAITING_REASONS = new Set(["liveStreamingNotEnabled"]);

export function fixLiveBroadcastsUrl(url: string): string {
  if (!/\/liveBroadcasts\?/.test(url)) return url;
  const u = new URL(url);
  if (u.searchParams.has("broadcastStatus")) u.searchParams.delete("mine");
  return u.toString();
}

type ErrorBody = { error?: { errors?: { reason?: string }[]; message?: string; code?: number } };

/** onChat: 수집기가 읽고 있는 진행 중 방송의 liveChatId(발송 대상). 방송이 끝나거나 채팅을 못 찾으면 null */
export function youtubeLabCollector(onWaiting: (waiting: boolean) => void = () => {}, onChat: (liveChatId: string | null) => void = () => {}): Collector {
  return (env: CollectorEnv) => {
    const http: CollectorEnv["http"] = async (url, init) => {
      const isBroadcasts = /\/liveBroadcasts\?/.test(url);
      const res = await env.http(isBroadcasts ? fixLiveBroadcastsUrl(url) : url, init);
      if (isBroadcasts) {
        if (res.ok) {
          const body = (await res.clone().json().catch(() => ({}))) as { items?: unknown[] };
          onWaiting((body.items?.length ?? 0) === 0);
        } else {
          const body = (await res.clone().json().catch(() => ({}))) as ErrorBody;
          const reason = body.error?.errors?.[0]?.reason ?? "unknown";
          env.logger.error("youtube liveBroadcasts 실패", { platform: "YOUTUBE", status: res.status, reason, message: body.error?.message ?? "" });
          if (res.status === 403 && WAITING_REASONS.has(reason)) {
            onWaiting(true);
            return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
        }
      } else if (/\/liveChat\/messages\?/.test(url) && (init?.method ?? "GET") === "GET") {
        if (res.ok) {
          onWaiting(false);
          onChat(new URL(url).searchParams.get("liveChatId"));
        } else if (res.status === 403 || res.status === 404) onChat(null);
      }
      return res;
    };
    return youtubeCollector({ ...env, http });
  };
}
