// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/youtube.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { inBatches, repeatUntilAborted } from "./runtime.ts";
import { withTimeout, type Collector } from "./collector.ts";
import { YOUTUBE_API } from "./providers.ts";
import { QuotaExceededError, ReauthRequiredError } from "./types.ts";
import { LINE_TEXT_MAX, type ChatLine } from "../unifiedChat/types.ts";

/**
 * YouTube 독립 채팅 수집 (공식 Live Streaming API, OAuth readonly).
 * 1) 방송자 본인의 진행 중 방송 찾기: liveBroadcasts.list(mine, active) — 1 unit
 * 2) 그 방송의 채팅: liveChatMessages.list를 응답의 pollingIntervalMillis(와 최소 간격) 뒤마다, nextPageToken으로 이어서 — 호출당 5 units
 * 하루 기본 할당량(10,000 units)은 앱 전체가 나눠 쓰므로 계수기(QuotaGuard)로 예산을 지킵니다(runtime.ts).
 * 문서(2026-12-18)상 streamList(서버 푸시)가 더 낮은 지연을 주지만 전송 형식(REST 스트리밍/gRPC)이 문서에 명시돼 있지 않아, 형식이 분명한 list를 씁니다.
 * 줄 id = `YOUTUBE:{liveChatMessage.id}` — 본체(FLEXTV)가 가져온 유튜브 줄과 같은 규칙입니다.
 */
const IDLE_MS = 90_000;
const RETRY_AFTER_RESET_MS = 5_000;
const BATCH = 10;

type Item = Record<string, unknown>;
const rec = (v: unknown): Item => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Item) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** 일반 채팅(textMessageEvent)만 줄로 만든다. 후원 · 멤버십 · 삭제 표시 등은 건너뜀(후원 메시지는 일반 채팅과 섞지 않음) */
export function youtubeLineFromItem(item: unknown, now: number): ChatLine | null {
  const it = rec(item);
  const snippet = rec(it.snippet);
  if (snippet.type !== "textMessageEvent") return null;
  const id = text(it.id);
  const body = (text(rec(snippet.textMessageDetails).messageText) || text(snippet.displayMessage)).trim();
  if (id === "" || body === "") return null;
  const author = rec(it.authorDetails);
  const published = Date.parse(text(snippet.publishedAt));
  const roles: ChatLine["author"]["roles"] = author.isChatOwner === true ? ["OWNER"] : author.isChatModerator === true ? ["MODERATOR"] : ["MEMBER"];
  return {
    id: `YOUTUBE:${id}`,
    platform: "YOUTUBE",
    externalMessageId: id,
    author: { id: text(author.channelId) || text(snippet.authorChannelId), name: text(author.displayName) || "시청자", roles },
    text: Array.from(body).slice(0, LINE_TEXT_MAX).join(""),
    at: Number.isFinite(published) ? Math.min(published, now) : now,
    hidden: null
  };
}

const errorReason = (body: Item): string => text(rec(rec(body.error).errors && (rec(body.error).errors as unknown[])[0]).reason);

export const youtubeCollector: Collector = async (env) => {
  let liveChatId: string | null = null;
  let pageToken: string | null = null;

  const call = async (path: string, units: number): Promise<{ status: number; body: Item }> => {
    if (!(await env.quota.take(units))) throw new QuotaExceededError("YouTube 하루 할당량을 다 써서 내일까지 수집을 멈춰요.");
    const res = await env.http(`${YOUTUBE_API}${path}`, { headers: { Authorization: `Bearer ${await env.tokens.accessToken()}` }, signal: withTimeout(env.signal) });
    const body = rec(await res.json().catch(() => ({})));
    if (res.status === 401) throw new ReauthRequiredError();
    if (res.status === 403 && ["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"].includes(errorReason(body))) throw new QuotaExceededError();
    if (res.status === 403 && ["insufficientPermissions", "forbidden"].includes(errorReason(body))) throw new ReauthRequiredError("YouTube 권한이 부족해요. 다시 연결해 주세요.");
    return { status: res.status, body };
  };

  return repeatUntilAborted(async () => {
    if (liveChatId === null) {
      const found = await call("/liveBroadcasts?part=snippet&broadcastStatus=active&mine=true&maxResults=1", 1);
      if (found.status !== 200) throw new Error(`YouTube 방송 조회 실패(${found.status})`);
      const first = rec((found.body.items as unknown[] | undefined)?.[0]);
      const chatId = text(rec(first.snippet).liveChatId);
      await env.report("CONNECTED", null);
      if (chatId === "") return IDLE_MS; // 진행 중인 방송이 없음 — 계속 기다림(오류 아님)
      liveChatId = chatId;
      pageToken = null;
    }
    const page = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
    const polled = await call(`/liveChat/messages?liveChatId=${encodeURIComponent(liveChatId)}&part=snippet,authorDetails&maxResults=200${page}`, 5);
    if (polled.status === 403 || polled.status === 404) {
      // 방송이 끝났거나(liveChatEnded) 채팅을 찾을 수 없음 → 다음에 진행 중 방송을 다시 찾는다
      liveChatId = null;
      pageToken = null;
      return RETRY_AFTER_RESET_MS;
    }
    if (polled.status !== 200) throw new Error(`YouTube 채팅 조회 실패(${polled.status})`);
    const now = env.now();
    const lines = ((polled.body.items as unknown[] | undefined) ?? []).map((i) => youtubeLineFromItem(i, now)).filter((l): l is ChatLine => l !== null);
    await inBatches(lines, BATCH, (line) => env.sink(line));
    await env.report("CONNECTED", null);
    pageToken = text(polled.body.nextPageToken) || null;
    if (text(polled.body.offlineAt) !== "") {
      liveChatId = null;
      pageToken = null;
      return IDLE_MS;
    }
    return Math.max(Number(polled.body.pollingIntervalMillis) || 0, env.youtubeMinPollMs);
  }, env.signal);
};
