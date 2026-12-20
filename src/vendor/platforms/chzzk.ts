// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/chzzk.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { createHash } from "node:crypto";
import { withTimeout, type Collector } from "./collector.ts";
import type { EioConnection } from "./eioClient.ts";
import { CHZZK_API } from "./providers.ts";
import { ReauthRequiredError } from "./types.ts";
import { LINE_TEXT_MAX, type ChatLine } from "../unifiedChat/types.ts";

/**
 * 치지직 독립 채팅 수집 (공식 Open API 세션, 2026-12-18 문서 기준).
 * 1) `GET /open/v1/sessions/auth`(Access Token) → 소켓 연결 url  2) socket.io(v2 규격)로 연결  3) SYSTEM `connected`의 sessionKey로
 * `POST /open/v1/sessions/events/subscribe/chat`  4) `CHAT` 이벤트 → 줄. 구독 이벤트 · 후원 이벤트는 받지 않습니다(채팅만).
 * 치지직 채팅 이벤트에는 메시지 고유 id가 없어, 줄 id = `CHZZK:{작성자 채널}:{messageTime}:{내용 해시}`로 만듭니다(같은 순간의 같은 말은 한 줄).
 * 연결이 끊기면 던져서 manager가 쉬었다 다시 붙입니다(문서에 재연결 규칙이 없고 예시도 reconnection:false라 우리가 새 세션을 받습니다).
 */
const SUBSCRIBE_TIMEOUT_MS = 15_000;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** 소켓이 객체 또는 JSON 문자열로 줄 수 있어 둘 다 받는다 */
export function asPayload(data: unknown): Rec {
  if (typeof data === "string") {
    try {
      return rec(JSON.parse(data));
    } catch {
      return {};
    }
  }
  return rec(data);
}

export function chzzkLineFromChat(payload: Rec, now: number): ChatLine | null {
  const content = text(payload.content).trim();
  const sender = text(payload.senderChannelId);
  if (content === "" || sender === "") return null;
  const profile = rec(payload.profile);
  const role = text(payload.userRoleCode);
  const time = Number(payload.messageTime);
  const hash = createHash("sha1").update(content).digest("hex").slice(0, 10);
  const externalMessageId = `${sender}:${Number.isFinite(time) ? time : now}:${hash}`;
  return {
    id: `CHZZK:${externalMessageId}`,
    platform: "CHZZK",
    externalMessageId,
    author: { id: sender, name: text(profile.nickname) || "시청자", roles: role === "streamer" ? ["OWNER"] : role === "streaming_channel_manager" || role === "streaming_chat_manager" ? ["MODERATOR"] : ["MEMBER"] },
    text: Array.from(content).slice(0, LINE_TEXT_MAX).join(""),
    at: Number.isFinite(time) ? Math.min(time, now) : now,
    hidden: null
  };
}

export const chzzkCollector: Collector = async (env) => {
  const auth = { Authorization: `Bearer ${await env.tokens.accessToken()}`, "Content-Type": "application/json" };
  const session = await env.http(`${CHZZK_API}/open/v1/sessions/auth`, { headers: auth, signal: withTimeout(env.signal) });
  if (session.status === 401 || session.status === 403) throw new ReauthRequiredError();
  if (!session.ok) throw new Error(`치지직 세션 요청 실패(${session.status})`);
  const url = text(rec(rec(await session.json().catch(() => ({}))).content).url);
  if (url === "") throw new Error("치지직 세션 주소를 받지 못했어요.");

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let connection: EioConnection | null = null;
    let subscribeTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (subscribeTimer) clearTimeout(subscribeTimer);
      env.signal.removeEventListener("abort", onAbort);
      connection?.close();
      if (error) reject(error);
      else resolve();
    };
    const onAbort = (): void => finish();
    const subscribe = (sessionKey: string): void => {
      env.tokens
        .accessToken()
        .then((token) =>
          env.http(`${CHZZK_API}/open/v1/sessions/events/subscribe/chat?sessionKey=${encodeURIComponent(sessionKey)}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, signal: withTimeout(env.signal) })
        )
        .then((res) => {
          if (res.status === 401 || res.status === 403) finish(new ReauthRequiredError("치지직 채팅 읽기 권한이 없어요. 다시 연결해 주세요."));
          else if (!res.ok) finish(new Error(`치지직 채팅 구독 실패(${res.status})`));
        })
        .catch((error: unknown) => finish(error instanceof Error ? error : new Error("치지직 채팅 구독 실패")));
    };
    connection = env.connect(url, {
      onEvent(name, data) {
        const payload = asPayload(data);
        if (name === "SYSTEM") {
          const type = text(payload.type);
          const body = rec(payload.data);
          if (type === "connected" && text(body.sessionKey) !== "") subscribe(text(body.sessionKey));
          else if (type === "unsubscribed") finish(new Error("치지직 채팅 구독이 해제됐어요."));
          else if (type === "subscribed") {
            if (subscribeTimer) clearTimeout(subscribeTimer);
            void env.report("CONNECTED", null);
          } else if (type === "revoked") finish(new ReauthRequiredError("치지직에서 채팅 읽기 동의가 철회됐어요. 다시 연결해 주세요."));
          return;
        }
        // 공식 문서(세션)의 이벤트 종류는 CHAT · DONATION · SUBSCRIPTION. 후원 · 구독은 받지 않고(구독 요청도 안 함) 와도 줄로 만들지 않는다.
        // 소켓 리스너 이름과 payload 형식(객체 · 문자열)은 문서에 예시가 없어, 이름이 CHAT이거나 알 수 없을 때 채팅 모양(작성자 채널 + 내용)으로 알아본다
        if (name === "DONATION" || name === "SUBSCRIPTION") return;
        const line = chzzkLineFromChat(payload, env.now());
        if (line) env.sink(line).catch((error: unknown) => env.logger.error("unichat chzzk sink failed", { message: error instanceof Error ? error.message : String(error) }));
      },
      onClose(reason) {
        finish(env.signal.aborted ? undefined : new Error(`치지직 연결이 끊어졌어요(${reason})`));
      }
    });
    subscribeTimer = setTimeout(() => finish(new Error("치지직 채팅 구독 확인을 받지 못했어요.")), SUBSCRIBE_TIMEOUT_MS);
    if (settled) return;
    if (env.signal.aborted) finish();
    else env.signal.addEventListener("abort", onAbort, { once: true });
  });
};
