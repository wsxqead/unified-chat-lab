// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/eioClient.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
/**
 * Engine.IO v3 / socket.io v2 웹소켓 클라이언트 (최소 구현). 치지직 세션이 "Socket.IO-client 1.0.0 ~ 2.0.3"만 지원한다고 문서에 있어(2026-12-18),
 * v4 클라이언트로는 붙지 못합니다. 옛 라이브러리를 의존성으로 들이는 대신 필요한 부분만(이벤트 수신 · ping) 직접 구현했습니다.
 * 규칙: 서버가 `0{sid,pingInterval,pingTimeout}`을 보내면 클라이언트가 pingInterval마다 `2`(ping)를 보내고 `3`(pong)을 기다린다(v3는 클라이언트가 ping).
 * 이벤트는 `42["이름", 데이터]`(ack id가 붙으면 `42<id>[...]`). 기본 네임스페이스 `/`는 서버가 `40`으로 알립니다.
 */
export type EioPacket =
  | { kind: "open"; pingInterval: number; pingTimeout: number }
  | { kind: "close" }
  | { kind: "pong" }
  | { kind: "namespace-connect" }
  | { kind: "namespace-disconnect" }
  | { kind: "event"; name: string; data: unknown }
  | { kind: "ignored" };

const asNumber = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback);

export function parseEioPacket(text: string): EioPacket {
  if (text === "") return { kind: "ignored" };
  const type = text[0];
  const rest = text.slice(1);
  if (type === "0") {
    try {
      const open = JSON.parse(rest) as Record<string, unknown>;
      return { kind: "open", pingInterval: asNumber(open.pingInterval, 25_000), pingTimeout: asNumber(open.pingTimeout, 20_000) };
    } catch {
      return { kind: "ignored" };
    }
  }
  if (type === "1") return { kind: "close" };
  if (type === "3") return { kind: "pong" };
  if (type === "4") {
    const sio = rest[0];
    if (sio === "0") return { kind: "namespace-connect" };
    if (sio === "1") return { kind: "namespace-disconnect" };
    if (sio === "2") {
      const body = rest.slice(1).replace(/^\d+/, "");
      try {
        const parsed = JSON.parse(body) as unknown;
        if (Array.isArray(parsed) && typeof parsed[0] === "string") return { kind: "event", name: parsed[0], data: parsed[1] };
      } catch {
        return { kind: "ignored" };
      }
    }
  }
  return { kind: "ignored" };
}

/** `https://host:443?auth=TOKEN` → Engine.IO 웹소켓 주소 */
export function eioUrl(sessionUrl: string): string {
  const url = new URL(sessionUrl);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.pathname = "/socket.io/";
  url.searchParams.set("EIO", "3");
  url.searchParams.set("transport", "websocket");
  return url.toString();
}

export type EioHandlers = {
  onEvent(name: string, data: unknown): void;
  /** 연결이 끝남(서버 close · 오류 · ping 응답 없음 · 우리가 닫음). 한 번만 불립니다 */
  onClose(reason: string): void;
};
export type EioConnection = { close(): void };
export type EioConnector = (sessionUrl: string, handlers: EioHandlers) => EioConnection;

/** 실제 연결. Node 22의 전역 WebSocket을 씁니다 */
export const webSocketConnector: EioConnector = (sessionUrl, handlers) => {
  const ws = new WebSocket(eioUrl(sessionUrl));
  let ended = false;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;
  const end = (reason: string): void => {
    if (ended) return;
    ended = true;
    if (pingTimer) clearInterval(pingTimer);
    if (pongTimer) clearTimeout(pongTimer);
    try {
      ws.close();
    } catch {
      /* 이미 닫힘 */
    }
    handlers.onClose(reason);
  };
  ws.addEventListener("message", (event) => {
    const packet = parseEioPacket(typeof event.data === "string" ? event.data : "");
    if (packet.kind === "open") {
      pingTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send("2");
        pongTimer = setTimeout(() => end("ping timeout"), packet.pingTimeout);
      }, packet.pingInterval);
    } else if (packet.kind === "pong") {
      if (pongTimer) clearTimeout(pongTimer);
    } else if (packet.kind === "close" || packet.kind === "namespace-disconnect") end("server closed");
    else if (packet.kind === "event") handlers.onEvent(packet.name, packet.data);
  });
  ws.addEventListener("close", () => end("socket closed"));
  ws.addEventListener("error", () => end("socket error"));
  return { close: () => end("closed by client") };
};
