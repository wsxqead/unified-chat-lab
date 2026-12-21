import type { EioConnector } from "../vendor/platforms/eioClient.ts";
import type { HttpFn } from "../vendor/platforms/types.ts";
import type { DebugHub } from "./debugLog.ts";

/** 수집기가 쓰는 http · 소켓 연결을 감싸 수신 내용을 디버그 허브에 흘린다(마스킹은 허브가). 수집기 코드는 그대로 두고 주입 지점(env.http · env.connect)만 바꾼다. */
const platformOfUrl = (url: string): string | null => {
  if (/googleapis\.com|accounts\.google\.com/.test(url)) return "YOUTUBE";
  if (/chzzk\.naver\.com|openapi\.chzzk/.test(url)) return "CHZZK";
  if (/^https:\/\/toon\.at\//.test(url)) return "TOONATION";
  return null;
};
/** 쿼리를 뺀 경로(쿼리에 토큰이 들어올 수 있어 로그에 싣지 않음) */
const pathOf = (url: string): string => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.replace(/\/[A-Za-z0-9_-]{16,}/g, "/••••")}`;
  } catch {
    return "(url)";
  }
};

export function teeHttp(base: HttpFn, hub: DebugHub): HttpFn {
  return async (url, init) => {
    const platform = platformOfUrl(url);
    const method = init?.method ?? "GET";
    let res: Response;
    try {
      res = await base(url, init);
    } catch (error) {
      hub.event({ platform, channel: "http", name: `${method} ${pathOf(url)}`, summary: `실패: ${error instanceof Error ? error.name : "error"}` });
      throw error;
    }
    hub.event({ platform, channel: "http", name: `${method} ${pathOf(url)}`, summary: `HTTP ${res.status}` });
    // 채팅 본문만 싣는다(토큰 교환 · 갱신 응답은 상태만 남기고 본문은 읽지 않음)
    if (res.ok && method === "GET" && /\/liveChat\/messages/.test(url)) {
      try {
        const body = (await res.clone().json()) as { items?: unknown[]; pollingIntervalMillis?: unknown; nextPageToken?: unknown; offlineAt?: unknown };
        hub.event({ platform: "YOUTUBE", channel: "http", name: "liveChat/messages items", summary: `${body.items?.length ?? 0}건 · poll ${String(body.pollingIntervalMillis ?? "?")}ms`, payload: { items: body.items ?? [], offlineAt: body.offlineAt } });
      } catch {
        /* 본문을 읽지 못해도 수집에는 영향 없음 */
      }
    }
    return res;
  };
}

export function teeConnect(base: EioConnector, hub: DebugHub): EioConnector {
  return (sessionUrl, handlers) => {
    hub.event({ platform: platformOfUrl(sessionUrl) ?? "CHZZK", channel: "socket", name: "connect", summary: `소켓 연결 시도(${pathOf(sessionUrl)})` });
    return base(sessionUrl, {
      onEvent(name, data) {
        hub.event({ platform: "CHZZK", channel: "socket", name, summary: "수신", payload: data });
        handlers.onEvent(name, data);
      },
      onClose(reason) {
        hub.event({ platform: "CHZZK", channel: "socket", name: "close", summary: reason });
        handlers.onClose(reason);
      }
    });
  };
}
