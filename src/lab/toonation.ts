import { createHash } from "node:crypto";
import { withTimeout, type Collector } from "../vendor/platforms/collector.ts";
import { ReauthRequiredError } from "../vendor/platforms/types.ts";
import type { OAuthProvider } from "../vendor/platforms/providers.ts";
import { LINE_TEXT_MAX, type ChatLine } from "../vendor/unifiedChat/types.ts";

/**
 * 투네이션 알림 위젯 수신 — **공식 API 가 아닌 위젯 프로토콜**이다(공식 연동 문서 · 서면 허용 미확인). 그래서 TOONATION_ENABLED=on 으로 직접 켠 사람만 쓴다.
 * 본인 크리에이터 계정의 알림 위젯 주소를 본인 PC 에서 OBS 처럼 열어 보는 것과 같은 동작만 한다: 인증 우회 · 다른 사람의 위젯 · 크롤링 없음.
 * 참고한 공개 구현(2종, 둘 다 비공식): nomomo/Twip-Toonation-Afreehp-Parser-Example(index.js), outstanding1301/donation-alert-api(Toonation.java).
 *   1) 위젯 페이지 HTML 안의 `"payload":"…"` 값을 읽는다 2) `wss://ws.toon.at/{payload}` 에 연결(옛 구현은 `wss://toon.at:8071/{payload}`, 2024-05 에 주소가 바뀌었다고 함)
 *   3) heartbeat: 공식 위젯의 WebSocket Messages 에 "#ping" · "#pong" **텍스트 메시지**가 주기적으로 보임(사용자 관찰). 방향 · 주기는 미확인 — 아래 HEARTBEAT 주석 4) JSON 메시지 `{code, content}` — code 101 = 후원, `content.{account, name, amount, message}`
 * **실제 연결로 확인되기 전까지 미확인**: 현재 서버가 위 구조를 그대로 쓰는지, 필드 이름, 테스트 알림과 실제 후원의 구분 필드. 원문은 디버그 화면에 남는다(마스킹).
 * 위젯 주소는 인증정보라 봉해서 저장하고(accessToken 자리), 화면 · 로그 · 오류 문구에 싣지 않는다.
 */
/**
 * HEARTBEAT (미확인 — 검증 완료로 취급하지 않는다)
 * - 확인됨(사용자 관찰): 공식 위젯 DevTools Messages 탭에 "#ping" / "#pong" 이 주기적으로 나타남. 이 탭은 **텍스트 · 바이너리 데이터 프레임만** 보여 주고 제어 프레임(opcode 9/10)은 보이지 않으므로 둘은 텍스트 메시지로 본다.
 * - 이전 구현은 ws 제어 프레임 ping 에 "#ping" 을 실어 보냈다 → 규격과 달랐다(제어 프레임 ≠ 텍스트 메시지). 지금은 텍스트 "#ping" 을 보낸다.
 * - 미확인: 누가 먼저 보내는지(서버 → 클라이언트 / 클라이언트 → 서버), 실제 주기. 12초는 공개 구현의 값일 뿐이다.
 *   그래서 (1) 서버가 보낸 "#ping" 에는 "#pong" 으로 답하고 (2) 우리도 이 주기로 "#ping" 을 보내며 (3) 수신한 "#ping"/"#pong" 의 간격을 진단 로그에 실측해 남긴다.
 * - 생존 판정: 어떤 수신이든(텍스트 · 제어 프레임) 마지막 수신 시각을 갱신하고, 아래 시간 동안 아무것도 오지 않으면 재연결한다.
 */
export const PING_MS = 12_000;
const PONG_TIMEOUT_MS = 30_000;
/**
 * 실제 위젯 HTML(2026-12 확인)의 초기화 구문: `window.payload = JSON.parse("{\u0022…\u0022payload\u0022:\u0022…\u0022…}"); Object.freeze(window.payload);`
 * → JSON.parse 에 넘기는 **JS 문자열 리터럴**(따옴표가 \u0022 로 이스케이프됨)을 읽고, 그 JSON 의 `payload` 문자열이 소켓 접속 값이다(영숫자 118자 확인).
 * 스크립트를 실행하지 않는다(eval · new Function · vm 없음): 리터럴만 정규식으로 잘라 아래 디코더로 해석하고 JSON.parse 로 읽는다.
 * 공개 구현의 `"payload":"…"` 형태는 이 페이지에 없어(이스케이프됨) 쓰지 않는다.
 */
const WINDOW_PAYLOAD_RE = /window\.payload\s*=\s*JSON\.parse\(\s*("(?:[^"\\\n\r]|\\.)*")\s*\)/;
const PAYLOAD_VALUE_RE = /^[A-Za-z0-9]{8,512}$/;
const SIMPLE_ESCAPES: Record<string, string> = { "\\": "\\", '"': '"', "'": "'", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "0": "\0" };
/** 따옴표를 포함한 JS 문자열 리터럴 → 문자열. 모르는 이스케이프가 있으면 null(추측하지 않음) */
export function decodeJsStringLiteral(literal: string): string | null {
  if (literal.length < 2 || literal[0] !== '"' || literal.at(-1) !== '"') return null;
  const body = literal.slice(1, -1);
  let bad = false;
  const out = body.replace(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g, (_m, u: string | undefined, x: string | undefined, c: string | undefined) => {
    if (u !== undefined) return String.fromCharCode(parseInt(u, 16));
    if (x !== undefined) return String.fromCharCode(parseInt(x, 16));
    const mapped = c === undefined ? undefined : SIMPLE_ESCAPES[c];
    if (mapped === undefined) bad = true;
    return mapped ?? "";
  });
  return bad ? null : out;
}
const MAX_REDIRECTS = 3;
const MAX_BODY_BYTES = 2_000_000;

/** 단계별 진단 기록. 비밀(주소 · payload · 토큰)은 절대 넣지 않는다 — 건수 · 상태 · 호스트 이름만 */
export type Trace = (step: string, summary: string, detail?: Record<string, unknown>) => void;
const noTrace: Trace = () => undefined;

export type PayloadResult = { ok: true; payload: string } | { ok: false; reason: string };
/** 단계별 실패 이유를 돌려준다(값은 싣지 않음) */
export function extractPayload(html: string): PayloadResult {
  const m = WINDOW_PAYLOAD_RE.exec(html);
  if (!m?.[1]) return { ok: false, reason: /window\.payload/.test(html) ? "window.payload 가 있으나 JSON.parse(\"…\") 형태가 아님" : "페이지에 window.payload 초기화 구문이 없음" };
  const json = decodeJsStringLiteral(m[1]);
  if (json === null) return { ok: false, reason: "payload 문자열 리터럴의 이스케이프를 해석하지 못함" };
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { ok: false, reason: "payload 문자열이 JSON 이 아님" };
  }
  const value = rec(data).payload;
  if (typeof value !== "string") return { ok: false, reason: "payload JSON 에 payload 문자열 필드가 없음" };
  if (!PAYLOAD_VALUE_RE.test(value)) return { ok: false, reason: "payload 값 형식이 영숫자 8~512자가 아님" };
  return { ok: true, payload: value };
}

export function isWidgetUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.hostname === "toon.at" && u.port === "" && /^\/widget\/[A-Za-z0-9_\-/]{8,}$/.test(u.pathname) && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}
/** 같은 위젯인지 비교하는 짧은 지문(주소 자체는 어디에도 싣지 않음) */
export const widgetFingerprint = (value: string): string => createHash("sha256").update(value).digest("hex").slice(0, 8);

/** send: WebSocket **텍스트 메시지** 전송("#ping" 등). 제어 프레임(ping/pong)은 ws 라이브러리가 자동 응답하므로 여기서 다루지 않는다 */
export type ToonSocket = { send(text: string): void; close(): void };
export type ToonConnector = (url: string, h: { onStage?(text: string): void; onOpen(): void; onMessage(text: string): void; onPong(): void; onClose(reason: string): void }) => ToonSocket;

/** 실제 연결: ws 패키지(ping 프레임을 보낼 수 있음). 오류 문구에 주소 · payload 가 섞이지 않게 원인 분류만 넘긴다 */
const sanitize = (text: string): string => text.replace(/wss?:\/\/\S+/g, "wss://(주소 생략)").replace(/[A-Za-z0-9_\-.=~]{24,}/g, "••••").slice(0, 160);
export function describeSocketError(error: unknown): string {
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  const hint: Record<string, string> = {
    ENOTFOUND: "DNS 조회 실패 — 소켓 호스트 이름이 없어졌거나 네트워크 문제",
    ECONNREFUSED: "서버가 연결을 거절(포트 닫힘) — 소켓 주소 · 포트가 바뀌었을 수 있음",
    ETIMEDOUT: "연결 시간 초과 — 방화벽 · 네트워크 확인",
    ECONNRESET: "연결이 서버에서 끊김",
    CERT_HAS_EXPIRED: "TLS 인증서 만료",
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: "TLS 인증서 검증 실패",
    ERR_TLS_CERT_ALTNAME_INVALID: "TLS 인증서 호스트 불일치"
  };
  const base = hint[code] ?? "";
  const msg = typeof e?.message === "string" ? sanitize(e.message) : "";
  return [code, base, !base && msg ? msg : ""].filter(Boolean).join(" · ") || "원인 불명";
}
export const wsConnector: ToonConnector = (url, h) => {
  let sock: { send(d: string): void; close(): void } | null = null;
  let closed = false;
  import("ws")
    .then(({ default: WS }) => {
      if (closed) return;
      const ws = new WS(url, { handshakeTimeout: 15_000 });
      sock = ws;
      ws.on("upgrade", (res: { statusCode?: number }) => h.onStage?.(`핸드셰이크 성공(HTTP ${res.statusCode ?? "?"})`));
      ws.on("open", () => h.onOpen());
      ws.on("message", (d: unknown) => h.onMessage(String(d)));
      ws.on("pong", () => h.onPong());
      ws.on("unexpected-response", (req: { destroy(): void }, res: { statusCode?: number; statusMessage?: string; headers?: Record<string, unknown>; resume(): void }) => {
        const kind = String(res.headers?.["content-type"] ?? "").split(";")[0] || "content-type 없음";
        res.resume();
        req.destroy();
        h.onClose(`핸드셰이크 거절: HTTP ${res.statusCode ?? "?"} ${res.statusMessage ?? ""} (${kind}) — 소켓 주소 · payload 만료 또는 서버 규격 변경 가능`.replace(/\s+/g, " "));
      });
      ws.on("close", (code: number, reason: Buffer) => h.onClose(`socket closed(${code}${reason?.length ? ` · ${sanitize(reason.toString())}` : ""})`));
      ws.on("error", (error: unknown) => h.onClose(`socket error: ${describeSocketError(error)}`));
    })
    .catch(() => h.onClose("ws 패키지를 불러오지 못했어요(npm install 필요)"));
  return {
    send: (d) => sock?.send(d),
    close: () => {
      closed = true;
      try {
        sock?.close();
      } catch {
        /* 이미 닫힘 */
      }
    }
  };
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** code 101(후원)만 줄로. 그 밖의 code 는 디버그에만 남는다 */
/** 위젯 `test` / `content.test_noti` 가 1 이면 테스트 후원. 줄 id 에 접두를 붙여 실제 후원과 섞이지 않게 한다 */
export const TEST_ID_PREFIX = "test-donation:";
export const isToonationTestLine = (line: ChatLine): boolean => line.platform === "TOONATION" && line.externalMessageId.startsWith(TEST_ID_PREFIX);
/** 후원 금액 단위: 투네이션 캐시(원화 환산 여부는 확인되지 않아 환산하지 않는다) */
export const TOONATION_UNIT = "TOONATION_CASH";

/** code 101(후원)만 줄로. 초기 설정(type 0 등 code 없는 메시지)과 그 밖의 code 는 줄이 되지 않는다.
 * 이벤트 고유 id 는 확인되지 않았다 — content.uid 는 중복 방지 키로 쓰지 않고(식별자 의미 미확인) 계정 · 금액 · 글 · 수신 초 단위로 만든다.
 * 같은 사람이 같은 금액 · 글을 1초 안에 보내면 한 줄로 합쳐질 수 있다(알려진 한계). */
export function toonationLineFromMessage(data: unknown, now: number): ChatLine | null {
  const msg = rec(data);
  if (Number(msg.type) === 0 || msg.code === undefined) return null;
  if (Number(msg.code) !== 101) return null;
  const c = rec(msg.content);
  const amount = Number(str(c.amount));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const account = str(c.account);
  const text = str(c.message).trim();
  const hash = createHash("sha1").update(`${text}|${amount}`).digest("hex").slice(0, 10);
  const who = account ? createHash("sha1").update(account).digest("hex").slice(0, 8) : "anonymous"; // 줄 id 에 계정 식별자를 그대로 싣지 않는다
  const isTest = Number(msg.test) === 1 || Number(c.test_noti) === 1;
  const externalMessageId = `${isTest ? TEST_ID_PREFIX : "donation:"}${who}:${amount}:${hash}:${Math.floor(now / 1000)}`;
  return {
    id: `TOONATION:${externalMessageId}`,
    platform: "TOONATION",
    externalMessageId,
    author: { id: account, name: str(c.name).trim().slice(0, 60) || "익명", roles: ["MEMBER"] },
    text: Array.from(text).slice(0, LINE_TEXT_MAX).join(""),
    kind: "DONATION",
    donation: { value: amount, unit: TOONATION_UNIT },
    at: now,
    hidden: null
  };
}

/** 위젯 주소는 OAuth 토큰이 아니므로 갱신 · 폐기할 것이 없다. tokenSource 가 만료로 보지 않게 아주 먼 만료 시각을 넣어 저장한다 */
export const WIDGET_NEVER_EXPIRES = 4_102_444_800_000;
export const toonationProvider: OAuthProvider = {
  platform: "TOONATION" as never,
  authUrl: () => {
    throw new Error("투네이션은 OAuth 가 아니라 위젯 주소를 입력해 연결합니다.");
  },
  exchange: async () => {
    throw new Error("not supported");
  },
  refresh: async (refreshToken, now) => ({ accessToken: refreshToken, refreshToken, expiresAt: now + 10 * 365 * 86_400_000, scope: "widget" }),
  channel: async () => {
    throw new Error("not supported");
  },
  revoke: async () => {
    /* 투네이션 쪽에 폐기할 토큰이 없다. 저장된 주소만 지운다(위젯 주소를 바꾸려면 투네이션에서 재발급) */
  }
};

const safeUrlLabel = (u: URL): string => `${u.host}${u.pathname.replace(/\/[A-Za-z0-9_-]{16,}/g, "/••••")}`;
const maskRuns = (t: string): string => t.replace(/[A-Za-z0-9_\-.=+/]{16,}/g, "••••").replace(/\s+/g, " ");
/** 위젯 페이지에서 연결 관련 키워드 주변만 잘라 긴 값은 가려서 돌려준다(진단용 — 비밀은 남지 않음) */
export function pageContexts(html: string, max = 4): string[] {
  const out: string[] = [];
  const re = /payload|websocket|ws\.toon\.at|socket/gi;
  let last = -100;
  for (const m of html.matchAll(re)) {
    if (m.index - last < 100) continue;
    last = m.index;
    out.push(maskRuns(html.slice(Math.max(0, m.index - 50), m.index + 70)));
    if (out.length >= max) break;
  }
  return out;
}

/**
 * 위젯 페이지를 읽어 연결 정보(payload)를 찾는다. 리다이렉트는 toon.at 안에서만 직접 따라가며(최대 ${MAX_REDIRECTS}회) 단계마다 trace 를 남긴다.
 * 못 찾으면 추측하지 않고 페이지 구조 단서(키워드 주변 · 스크립트 경로)를 trace 에 남긴다.
 */
export async function fetchPayload(http: (url: string, init?: RequestInit) => Promise<Response>, widgetUrl: string, signal: AbortSignal, trace: Trace = noTrace): Promise<string> {
  if (!isWidgetUrl(widgetUrl)) throw new ReauthRequiredError("저장된 위젯 주소 형식이 올바르지 않아요. 다시 입력해 주세요.");
  let current = new URL(widgetUrl);
  let res: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // eslint-disable-next-line no-await-in-loop -- 리다이렉트는 순서대로 따라가야 한다(최대 3회)
    res = await http(current.toString(), { signal: withTimeout(signal), redirect: "manual" });
    if (res.status < 300 || res.status >= 400) break;
    const loc = res.headers.get("location");
    if (!loc) throw new Error(`투네이션 위젯 페이지가 리다이렉트(HTTP ${res.status})했지만 이동 위치가 없어요.`);
    const next = new URL(loc, current);
    trace("redirect", `HTTP ${res.status} → ${safeUrlLabel(next)}`, { status: res.status, sameHost: next.hostname === current.hostname });
    if (next.protocol !== "https:" || next.hostname !== "toon.at") throw new Error(`투네이션 위젯 페이지가 다른 호스트(${next.hostname})로 리다이렉트해서 따라가지 않았어요.`);
    if (/\/(login|signin|auth)/i.test(next.pathname)) throw new ReauthRequiredError("위젯 주소가 로그인 페이지로 이동돼요. 주소가 폐기됐거나 만료됐을 수 있어요. 투네이션에서 다시 확인해 주세요.");
    current = next;
  }
  if (!res || (res.status >= 300 && res.status < 400)) throw new Error(`투네이션 위젯 페이지 리다이렉트가 ${MAX_REDIRECTS}회를 넘었어요.`);
  if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) throw new ReauthRequiredError("위젯 주소가 유효하지 않거나 폐기됐어요. 투네이션에서 주소를 확인해 다시 입력해 주세요.");
  if (!res.ok) throw new Error(`투네이션 위젯 페이지 응답 오류(HTTP ${res.status})`);

  const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim() || "(없음)";
  const text = await res.text();
  const html = text.length > MAX_BODY_BYTES ? text.slice(0, MAX_BODY_BYTES) : text;
  const payloadCount = (html.match(/payload/gi) ?? []).length;
  const scriptSrcs = [...html.matchAll(/<script[^>]+src\s*=\s*["']([^"']+)["']/gi)].map((m) => { try { return safeUrlLabel(new URL(m[1] ?? "", current)); } catch { return "(url)"; } }).slice(0, 8);
  trace("page", `HTTP ${res.status} · ${contentType} · 본문 ${html.length}자 · "payload" ${payloadCount}회 · script ${(html.match(/<script/gi) ?? []).length}개(외부 ${scriptSrcs.length})`, { contentType, contentLength: res.headers.get("content-length"), bodyChars: html.length, payloadCount, externalScripts: scriptSrcs });

  const found = extractPayload(html);
  if (found.ok) {
    trace("payload", `window.payload 파싱 성공(JSON.parse 문자열 리터럴 해석, 길이 ${found.payload.length})`);
    return found.payload;
  }
  trace("payload", `추출 실패: ${found.reason}`);
  pageContexts(html).forEach((c, i) => trace("context", `#${i + 1} …${c}…`));
  // 화면 오류 문구는 120자에서 잘린다. 자세한 구조 단서는 디버그의 "진단 · context" 항목에 있다
  throw new Error(`연결 정보(payload) 못 찾음: ${found.reason}`);
}

/** 디버그 화면용: 초기 설정(type 0)에는 외부 플랫폼 인증 토큰이 있어 원문을 싣지 않고 키 이름만 남긴다. 후원은 식별 · 링크 필드를 뺀다 */
const OMIT_KEYS = new Set(["uid", "image", "tts_link", "rec_link", "video_info"]);
export function describeToonMessage(text: string): { summary: string; payload: unknown } {
  if (text === "#ping" || text === "#pong") return { summary: `텍스트 ${text}`, payload: null };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { summary: "JSON 아닌 텍스트(본문 생략)", payload: { chars: text.length } };
  }
  const msg = rec(data);
  if (Number(msg.code) === 101) {
    const content: Rec = {};
    for (const [k, v] of Object.entries(rec(msg.content))) content[k] = OMIT_KEYS.has(k) ? "(생략)" : v;
    return { summary: Number(msg.test) === 1 || Number(content.test_noti) === 1 ? "후원(테스트)" : "후원", payload: { code: 101, test: msg.test ?? null, content } };
  }
  const isConfig = Number(msg.type) === 0 || "conf" in msg || "token" in msg;
  return { summary: isConfig ? "초기 설정 메시지(원문 생략)" : `기타 메시지(code ${String(msg.code ?? msg.type ?? "?")}, 본문 생략)`, payload: { type: msg.type ?? null, code: msg.code ?? null, keys: Object.keys(msg).slice(0, 20) } };
}

export function toonationCollector(connector: ToonConnector, hooks: { onMessage?(e: { summary: string; payload: unknown }): void; socketHost?: string; trace?: Trace } = {}): Collector {
  const host = hooks.socketHost ?? "wss://ws.toon.at";
  return async (env) => {
    const trace = hooks.trace ?? noTrace;
    const widgetUrl = await env.tokens.accessToken();
    trace("start", "수집 시작 — 위젯 페이지 확인");
    let payload: string;
    try {
      payload = await fetchPayload(env.http, widgetUrl, env.signal, trace);
    } catch (error) {
      if (!env.signal.aborted) trace("error", `연결 정보 확인 실패: ${error instanceof Error ? error.message : "원인 불명"}`);
      throw error;
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let ping: ReturnType<typeof setInterval> | null = null;
      let lastPong = env.now();
      const beat: Record<string, { at: number; n: number }> = {};
      let socket: ToonSocket | null = null;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        if (ping) clearInterval(ping);
        env.signal.removeEventListener("abort", onAbort);
        socket?.close();
        if (error) reject(error);
        else resolve();
      };
      const onAbort = (): void => finish();
      trace("socket", `소켓 연결 시도(${host.replace(/^wss?:\/\//, "")}/••••)`);
      socket = connector(`${host}/${encodeURIComponent(payload)}`, {
        onStage: (text) => trace("socket", text),
        onOpen() {
          trace("socket", "소켓 열림 — 메시지 대기");
          lastPong = env.now();
          void env.report("CONNECTED", null);
          ping = setInterval(() => {
            if (env.now() - lastPong > PONG_TIMEOUT_MS) return finish(new Error("투네이션 연결 응답이 없어 다시 연결해요(ping 시간 초과)."));
            try {
              socket?.send("#ping");
            } catch {
              finish(new Error("투네이션 ping 전송 실패"));
            }
          }, PING_MS);
        },
        onPong: () => void (lastPong = env.now()),
        onMessage(text) {
          lastPong = env.now();
          if (text === "#ping" || text === "#pong") {
            // 실측: 같은 종류 수신 간격을 처음 6번까지 남긴다(주기 · 방향 확인용)
            const prev = beat[text];
            const at = env.now();
            beat[text] = { at, n: (prev?.n ?? 0) + 1 };
            if ((prev?.n ?? 0) < 6) trace("heartbeat", `수신(서버→클라이언트, 텍스트) ${text}${prev ? ` · 직전 ${text} 와 간격 ${at - prev.at}ms` : " · 첫 수신"}`);
            if (text === "#ping") {
              try {
                socket?.send("#pong");
              } catch {
                /* 닫히는 중 */
              }
            }
            hooks.onMessage?.({ summary: `텍스트 ${text}`, payload: null });
            return;
          }
          hooks.onMessage?.(describeToonMessage(text));
          let data: unknown;
          try {
            data = JSON.parse(text);
          } catch {
            return;
          }
          const line = toonationLineFromMessage(data, env.now());
          if (line) env.sink(line).catch(() => env.logger.error("toonation sink failed", { platform: "TOONATION" }));
        },
        onClose: (reason) => (trace("socket", `소켓 종료: ${reason}`), finish(env.signal.aborted ? undefined : new Error(`투네이션 연결이 끊어졌어요(${reason})`)))
      });
      if (settled) return;
      if (env.signal.aborted) finish();
      else env.signal.addEventListener("abort", onAbort, { once: true });
    });
  };
}
