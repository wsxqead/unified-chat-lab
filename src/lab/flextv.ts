import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { lineFromFlextvChat } from "../vendor/unifiedChat/fromFlextv.ts";
import { LINE_TEXT_MAX, type ChatLine } from "../vendor/unifiedChat/types.ts";
import type { DebugHub } from "./debugLog.ts";
import type { Feed, LineSource } from "./feed.ts";
import { maskId } from "./mask.ts";

/**
 * FLEXTV 수신기. FLEXTV 는 OAuth 가 아니라 **본체 서버가 도우미로 밀어 주는** `POST /event/message`(`{type, id, bjid, data}`)로만 들어온다(원본 docs/api-design/03 A1).
 * 그래서 "계정 연동" 대신: ① 이 lab 이 받을 회원(FLEXTV_MEMBER_UID)을 .env 로 정하고 ② 수신을 켜고 끈다(수집 시작/중지) ③ 다른 회원 id 의 이벤트는 거절(격리).
 * 실제 FLEXTV 이벤트가 이 PC 로 오려면 FLEXTV 쪽 이벤트 주소가 이 PC(터널 등)를 가리켜야 하는데, 그건 본체 설정이라 이 프로젝트에서 바꾸지 않는다.
 * 채팅 변환은 원본 `lineFromFlextvChat` 를 그대로 쓴다. 후원(notice type 1)은 원본 신규 도우미가 통합 채팅 줄로 만들지 않던 부분이라 lab 에서 **추정 매핑**(미확인)으로 표시만 한다.
 */
export type FlextvState = { configured: boolean; enabled: boolean; memberUid: string | null; bjid: string | null; tokenRequired: boolean; received: number; refused: number; lastEventAt: number | null; lastRefusal: string | null };

type Envelope = { returnCode: 1; message: string; resultMap: { returnVal: 0 | 1 } };
const ok = (): Envelope => ({ returnCode: 1, message: "ok", resultMap: { returnVal: 1 } });
const refused = (message: string): Envelope => ({ returnCode: 1, message, resultMap: { returnVal: 0 } });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const idOf = (v: unknown): string | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : typeof v === "string" && /^[1-9]\d{0,18}$/.test(v) ? v : null);

export function flextvDonationLine(data: Record<string, unknown>, now: number, newId: () => string = randomUUID): ChatLine | null {
  const raw = typeof data.msg === "string" ? /^\s*(\d+)/.exec(data.msg)?.[1] : typeof data.msg === "number" ? String(data.msg) : undefined;
  const value = raw === undefined ? 0 : Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  const nick = typeof data.nick === "string" ? data.nick.trim() : "";
  const externalMessageId = `donation:${newId()}`;
  return {
    id: `FLEXTV:${externalMessageId}`,
    platform: "FLEXTV",
    externalMessageId,
    author: { id: typeof data.mid === "string" || typeof data.mid === "number" ? String(data.mid).slice(0, 64) : "", name: Array.from(nick || "후원자").slice(0, 60).join(""), roles: [] },
    text: "",
    kind: "DONATION",
    donation: { value, unit: "FLEXTV" },
    at: now,
    hidden: null
  };
}

export type FlextvReceiver = {
  state(): FlextvState;
  setEnabled(enabled: boolean): void;
  /** token: 요청에서 읽은 공유 토큰(설정했을 때만 검사). source: 모의 버튼으로 보낸 것은 MOCK */
  handle(body: unknown, opts: { source: LineSource; token: string | null }): { status: number; body: Envelope };
};

export function createFlextvReceiver(deps: { config: { memberUid: string; bjid: string; eventToken: string | null } | null; feed: Feed; hub: DebugHub; stateFile: string; now?: () => number }): FlextvReceiver {
  const now = deps.now ?? Date.now;
  let enabled = true;
  if (existsSync(deps.stateFile)) {
    try {
      enabled = (JSON.parse(readFileSync(deps.stateFile, "utf8")) as { flextvEnabled?: boolean }).flextvEnabled !== false;
    } catch {
      /* 기본값 */
    }
  }
  let received = 0;
  let refusedCount = 0;
  let lastEventAt: number | null = null;
  let lastRefusal: string | null = null;
  const refuse = (message: string, status = 200): { status: number; body: Envelope } => {
    refusedCount++;
    lastRefusal = message;
    deps.hub.log("info", "FLEXTV", `이벤트 거절: ${message}`);
    return { status, body: refused(message) };
  };
  return {
    state: () => ({ configured: deps.config !== null, enabled, memberUid: deps.config ? maskId(deps.config.memberUid) : null, bjid: deps.config?.bjid ?? null, tokenRequired: Boolean(deps.config?.eventToken), received, refused: refusedCount, lastEventAt, lastRefusal }),
    setEnabled(next) {
      enabled = next;
      mkdirSync(dirname(deps.stateFile), { recursive: true });
      writeFileSync(deps.stateFile, JSON.stringify({ flextvEnabled: enabled }));
      deps.hub.log("state", "FLEXTV", next ? "수신 시작" : "수신 중지");
    },
    handle(body, { source, token }) {
      const cfg = deps.config;
      if (!cfg) return refuse("FLEXTV 회원이 설정되지 않았어요(FLEXTV_MEMBER_UID).", 503);
      if (cfg.eventToken && source === "REAL" && token !== cfg.eventToken) return refuse("수신 토큰이 맞지 않아요.", 401);
      if (!isRecord(body)) return refuse("인자값이 올바르지 않습니다.");
      const debugPayload = { ...body, id: idOf(body.id) ? maskId(String(body.id)) : body.id };
      deps.hub.event({ platform: "FLEXTV", channel: source === "MOCK" ? "mock" : "receiver", name: `event/message ${String(body.type)}`, summary: source === "MOCK" ? "모의 전송" : "FLEXTV 본체 수신", payload: debugPayload });
      if (!enabled) return refuse("수신이 꺼져 있어요(수집 중지 상태).");
      const memberUid = idOf(body.id);
      const data = body.data;
      if (typeof body.type !== "string" || memberUid === null || !isRecord(data) || Object.keys(data).length === 0) return refuse("인자값이 올바르지 않습니다.");
      if (memberUid !== cfg.memberUid) return refuse("이 lab 이 받는 회원의 이벤트가 아니에요."); // 회원 격리
      const t = now();
      let line: ChatLine | null = null;
      if (body.type === "chat") line = lineFromFlextvChat({ type: "chat", memberUid, bjid: String(body.bjid ?? cfg.bjid), data: { ...data } }, t);
      else if (body.type === "notice" && String(data.type).trim() === "1" && data.isluckycard !== "Y") line = flextvDonationLine(data, t);
      else return refuse("아직 받지 않는 이벤트예요.");
      if (line === null) return refuse("읽을 수 있는 내용이 아니에요.");
      line = { ...line, text: Array.from(line.text).slice(0, LINE_TEXT_MAX).join("") };
      received++;
      lastEventAt = t;
      if (source === "MOCK") line = { ...line, id: line.id.replace("FLEXTV:", "FLEXTV:mock-"), externalMessageId: `mock-${line.externalMessageId}` };
      const added = deps.feed.add(line, source);
      deps.hub.event({ platform: "FLEXTV", channel: "sink", name: line.kind === "DONATION" ? "donation" : "line", summary: `${added ? "추가" : "중복"} · ${source}`, payload: line });
      return { status: 200, body: ok() };
    }
  };
}
