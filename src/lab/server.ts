import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { HttpError } from "../vendor/errors.ts";
import { PLATFORMS } from "../vendor/unifiedChat/types.ts";
import type { ConnectMode, Lab } from "./app.ts";
import { ROOT } from "./config.ts";
import { isPlatform, type MockKind } from "./mock.ts";

/**
 * 로컬 HTTP 서버(의존성 없음). 기본은 127.0.0.1 에만 바인딩.
 * 보안: ① Host 검사(DNS rebinding 방지) ② 상태를 바꾸는 /api 요청은 `X-Lab: 1` 헤더 + 같은 출처(Origin) 필수(다른 사이트의 form/fetch 차단)
 * ③ 응답에 토큰 · 비밀값 없음(상태 · 디버그는 마스킹된 값만) ④ /event/message(FLEXTV 본체 수신)만 Host · Origin 검사 제외(선택 토큰).
 */
const PUBLIC_DIR = join(ROOT, "public");
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const BODY_MAX = 16 * 1024;

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
};

async function readBody(req: IncomingMessage): Promise<{ ok: true; value: unknown } | { ok: false; status: number }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > BODY_MAX) return { ok: false, status: 413 };
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { ok: false, status: 400 };
  }
}

export function createLabServer(lab: Lab): Server {
  const { port } = lab.config;
  const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`).concat(lab.config.redirectBase));
  const sseClients = new Set<ServerResponse>();
  const push = (event: string, data: unknown): void => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of sseClients) c.write(frame);
  };
  lab.feed.subscribe((entry) => push("feed", entry));
  lab.hub.onEvent((e) => push("debug", e));
  lab.hub.onLog((e) => push("log", e));
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  lab.onStateChange(() => {
    if (stateTimer) return;
    stateTimer = setTimeout(() => {
      stateTimer = null;
      void lab.state().then((s) => push("state", s));
    }, 500);
  });
  const heartbeat = setInterval(() => sseClients.forEach((c) => c.write(": ping\n\n")), 20_000);

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname;
    const method = req.method ?? "GET";

    if (method === "POST" && path === "/event/message") {
      const body = await readBody(req);
      if (!body.ok) return json(res, body.status, { returnCode: 1, message: "인자값이 올바르지 않습니다.", resultMap: { returnVal: 0 } });
      const token = (req.headers["x-lab-token"] as string | undefined) ?? url.searchParams.get("token");
      const r = lab.flextv.handle(body.value, { source: "REAL", token: token ?? null });
      return json(res, r.status, r.body);
    }

    if (!hosts.has(req.headers.host ?? "")) return json(res, 403, { error: { code: "BAD_HOST", message: "허용되지 않은 Host 예요." } });

    if (path.startsWith("/api/") && method !== "GET") {
      const origin = req.headers.origin;
      if (req.headers["x-lab"] !== "1" || (origin !== undefined && !origins.has(origin))) return json(res, 403, { error: { code: "FORBIDDEN", message: "같은 출처의 화면에서만 요청할 수 있어요." } });
    }

    // OAuth 복귀(제공자가 브라우저를 보냄) — 경로는 원본 신규 도우미와 같아 같은 리디렉션 URI 를 쓴다
    const cb = /^\/api\/v1\/unified-chat\/oauth\/([A-Z]+)\/callback$/.exec(path);
    if (method === "GET" && cb) {
      const platform = cb[1]!;
      let target = `/?link=fail&platform=${encodeURIComponent(platform)}`;
      if (isPlatform(platform)) {
        const result = await lab
          .complete(platform, { code: url.searchParams.get("code"), state: url.searchParams.get("state"), denied: url.searchParams.has("error") })
          .catch(() => ({ ok: false as const }));
        if (result.ok) target = `/?link=ok&platform=${platform}&outcome=${"outcome" in result && result.outcome ? result.outcome : ""}`;
      }
      res.writeHead(302, { Location: target, "Cache-Control": "no-store" });
      return void res.end();
    }

    if (method === "GET" && path === "/api/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(": ok\n\n");
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }
    if (method === "GET" && path === "/api/state") return json(res, 200, await lab.state());
    if (method === "GET" && path === "/api/feed") return json(res, 200, { entries: lab.feed.list() });
    if (method === "GET" && path === "/api/debug") return json(res, 200, { events: lab.hub.events(), logs: lab.hub.logs() });

    if (method === "POST" && path === "/api/clear") {
      const body = await readBody(req);
      const what = body.ok && typeof body.value === "object" && body.value !== null ? (body.value as { what?: string }).what : undefined;
      if (what === "debug") lab.hub.clear();
      else lab.feed.clear(what === "mock" ? "MOCK" : undefined);
      return json(res, 200, { ok: true });
    }

    const body = method === "GET" || method === "HEAD" ? { ok: true as const, value: {} } : await readBody(req);
    if (!body.ok) return json(res, body.status, { error: { code: "BAD_BODY", message: "본문을 읽을 수 없어요." } });
    const input = (typeof body.value === "object" && body.value !== null ? body.value : {}) as Record<string, unknown>;

    const action = /^\/api\/platforms\/([A-Z]+)\/(connect|collection)$/.exec(path);
    const remove = /^\/api\/platforms\/([A-Z]+)$/.exec(path);
    const platform = (action ?? remove)?.[1];
    if (platform !== undefined) {
      if (!isPlatform(platform)) return json(res, 404, { error: { code: "NOT_FOUND", message: "모르는 플랫폼이에요." } });
      if (method === "POST" && action?.[2] === "connect") {
        const mode = (["link", "reauth", "change"] as const).includes(input.mode as ConnectMode) ? (input.mode as ConnectMode) : "link";
        return json(res, 200, await lab.connect(platform, mode));
      }
      if (method === "PUT" && action?.[2] === "collection") {
        await lab.setCollecting(platform, input.enabled === true);
        return json(res, 200, { ok: true });
      }
      if (method === "DELETE" && remove) {
        await lab.disconnect(platform);
        return json(res, 200, { ok: true });
      }
    }

    // ---- YouTube 채팅 발송 · 채팅 매니저 검증(자동 발송은 화면에서 명시적으로 켜야 함) ----
    if (path.startsWith("/api/youtube/")) {
      const yt = lab.youtube;
      if (method === "GET" && path === "/api/youtube/bot") return json(res, 200, await yt.state());
      if (method === "POST" && path === "/api/youtube/consent") return json(res, 200, await yt.consent());
      if (method === "PUT" && path === "/api/youtube/mode") {
        yt.setMode(input.mode);
        return json(res, 200, { ok: true });
      }
      if (method === "POST" && path === "/api/youtube/send") {
        const r = await yt.send(typeof input.text === "string" ? input.text : "");
        return json(res, r.ok ? 200 : 422, r.ok ? { ok: true, status: r.status, units: r.units } : { ok: false, error: { code: r.code, reason: r.reason, status: r.status, message: r.message || r.reason } });
      }
      if (method === "PUT" && path === "/api/youtube/commands") {
        yt.setCommands(input.items, typeof input.respondToOwner === "boolean" ? input.respondToOwner : undefined);
        return json(res, 200, { ok: true });
      }
      if (method === "PUT" && path === "/api/youtube/auto-reply") {
        yt.setAutoReply(input.enabled === true);
        return json(res, 200, { ok: true });
      }
      if (method === "PUT" && path === "/api/youtube/timers") {
        yt.setTimers(input.items);
        return json(res, 200, { ok: true });
      }
      if (method === "POST" && path === "/api/youtube/timers/start") {
        yt.startTimers();
        return json(res, 200, { ok: true });
      }
      if (method === "POST" && path === "/api/youtube/timers/stop") {
        yt.stopTimers();
        return json(res, 200, { ok: true });
      }
    }

    if (method === "POST" && path === "/api/toonation/widget") {
      return json(res, 200, await lab.connectToonation(typeof input.url === "string" ? input.url : ""));
    }
    if (method === "POST" && path === "/api/mock/emit") {
      if (!isPlatform(input.platform)) return json(res, 400, { error: { code: "BAD_PLATFORM", message: `platform 은 ${PLATFORMS.join(" · ")} 중 하나예요.` } });
      const kind = (["CHAT", "DONATION", "SUBSCRIPTION"] as const).includes(input.kind as MockKind) ? (input.kind as MockKind) : "CHAT";
      const line = lab.emitMock(input.platform, kind, {
        ...(typeof input.text === "string" ? { text: input.text } : {}),
        ...(typeof input.name === "string" && input.name.trim() ? { name: input.name.trim() } : {}),
        ...(typeof input.amount === "number" ? { amount: input.amount } : {})
      });
      return json(res, 200, { id: line.id });
    }
    if (method === "POST" && path === "/api/mock/auto") {
      lab.setMockAuto(input.enabled === true, Array.isArray(input.platforms) ? input.platforms.filter(isPlatform) : undefined);
      return json(res, 200, { ok: true });
    }

    if (method === "GET" && (path === "/" || path === "/index.html" || path === "/app.js" || path === "/style.css")) {
      const file = path === "/" ? "/index.html" : path;
      const data = await readFile(join(PUBLIC_DIR, file));
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
      return void res.end(data);
    }
    json(res, 404, { error: { code: "NOT_FOUND", message: `${method} ${path} 없음` } });
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (error instanceof HttpError) return json(res, error.status, { error: { code: error.code, message: error.message } });
      lab.hub.logger.error("요청 처리 실패", { message: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) json(res, 500, { error: { code: "INTERNAL", message: "처리하지 못했어요. 오류 로그를 확인하세요." } });
    });
  });
  server.on("close", () => clearInterval(heartbeat));
  return server;
}
