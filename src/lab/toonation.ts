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
 *   3) 약 12초마다 WebSocket ping 프레임("#ping") 4) JSON 메시지 `{code, content}` — code 101 = 후원, `content.{account, name, amount, message}`
 * **실제 연결로 확인되기 전까지 미확인**: 현재 서버가 위 구조를 그대로 쓰는지, 필드 이름, 테스트 알림과 실제 후원의 구분 필드. 원문은 디버그 화면에 남는다(마스킹).
 * 위젯 주소는 인증정보라 봉해서 저장하고(accessToken 자리), 화면 · 로그 · 오류 문구에 싣지 않는다.
 */
export const PING_MS = 12_000;
const PONG_TIMEOUT_MS = 30_000;
const PAYLOAD_RE = /"payload"\s*:\s*"([a-zA-Z0-9]+)"/;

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

export type ToonSocket = { ping(data: string): void; close(): void };
export type ToonConnector = (url: string, h: { onOpen(): void; onMessage(text: string): void; onPong(): void; onClose(reason: string): void }) => ToonSocket;

/** 실제 연결: ws 패키지(ping 프레임을 보낼 수 있음). 오류 문구에 주소가 섞이지 않게 일반 문구만 넘긴다 */
export const wsConnector: ToonConnector = (url, h) => {
  let sock: { ping(d: string): void; close(): void } | null = null;
  let closed = false;
  import("ws")
    .then(({ default: WS }) => {
      if (closed) return;
      const ws = new WS(url, { handshakeTimeout: 15_000 });
      sock = ws;
      ws.on("open", () => h.onOpen());
      ws.on("message", (d: unknown) => h.onMessage(String(d)));
      ws.on("pong", () => h.onPong());
      ws.on("close", (code: number) => h.onClose(`socket closed(${code})`));
      ws.on("error", () => h.onClose("socket error"));
    })
    .catch(() => h.onClose("ws 패키지를 불러오지 못했어요(npm install 필요)"));
  return {
    ping: (d) => sock?.ping(d),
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
export function toonationLineFromMessage(data: unknown, now: number): ChatLine | null {
  const msg = rec(data);
  if (Number(msg.code) !== 101) return null;
  const c = rec(msg.content);
  const amount = Number(str(c.amount));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const account = str(c.account);
  const text = str(c.message).trim();
  const hash = createHash("sha1").update(`${text}|${amount}`).digest("hex").slice(0, 10);
  const who = account ? createHash("sha1").update(account).digest("hex").slice(0, 8) : "anonymous"; // 줄 id 에 계정 식별자를 그대로 싣지 않는다
  const externalMessageId = `donation:${who}:${amount}:${hash}:${Math.floor(now / 1000)}`;
  return {
    id: `TOONATION:${externalMessageId}`,
    platform: "TOONATION",
    externalMessageId,
    author: { id: account, name: str(c.name).trim().slice(0, 60) || "익명", roles: ["MEMBER"] },
    text: Array.from(text).slice(0, LINE_TEXT_MAX).join(""),
    kind: "DONATION",
    donation: { value: amount, unit: "KRW" },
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

export async function fetchPayload(http: (url: string, init?: RequestInit) => Promise<Response>, widgetUrl: string, signal: AbortSignal): Promise<string> {
  if (!isWidgetUrl(widgetUrl)) throw new ReauthRequiredError("저장된 위젯 주소 형식이 올바르지 않아요. 다시 입력해 주세요.");
  const res = await http(widgetUrl, { signal: withTimeout(signal) });
  if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) throw new ReauthRequiredError("위젯 주소가 유효하지 않거나 폐기됐어요. 투네이션에서 주소를 확인해 다시 입력해 주세요.");
  if (!res.ok) throw new Error(`투네이션 위젯 페이지 응답 오류(HTTP ${res.status})`);
  const match = PAYLOAD_RE.exec(await res.text());
  if (!match?.[1]) throw new Error("위젯 페이지에서 연결 정보(payload)를 찾지 못했어요. 투네이션 위젯 구조가 바뀌었을 수 있어요.");
  return match[1];
}

export function toonationCollector(connector: ToonConnector, hooks: { onMessage?(text: string): void; socketHost?: string } = {}): Collector {
  const host = hooks.socketHost ?? "wss://ws.toon.at";
  return async (env) => {
    const widgetUrl = await env.tokens.accessToken();
    const payload = await fetchPayload(env.http, widgetUrl, env.signal);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let ping: ReturnType<typeof setInterval> | null = null;
      let lastPong = env.now();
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
      socket = connector(`${host}/${payload}`, {
        onOpen() {
          lastPong = env.now();
          void env.report("CONNECTED", null);
          ping = setInterval(() => {
            if (env.now() - lastPong > PONG_TIMEOUT_MS) return finish(new Error("투네이션 연결 응답이 없어 다시 연결해요(ping 시간 초과)."));
            try {
              socket?.ping("#ping");
            } catch {
              finish(new Error("투네이션 ping 전송 실패"));
            }
          }, PING_MS);
        },
        onPong: () => void (lastPong = env.now()),
        onMessage(text) {
          lastPong = env.now();
          hooks.onMessage?.(text);
          let data: unknown;
          try {
            data = JSON.parse(text);
          } catch {
            return;
          }
          const line = toonationLineFromMessage(data, env.now());
          if (line) env.sink(line).catch(() => env.logger.error("toonation sink failed", { platform: "TOONATION" }));
        },
        onClose: (reason) => finish(env.signal.aborted ? undefined : new Error(`투네이션 연결이 끊어졌어요(${reason})`))
      });
      if (settled) return;
      if (env.signal.aborted) finish();
      else env.signal.addEventListener("abort", onAbort, { once: true });
    });
  };
}
