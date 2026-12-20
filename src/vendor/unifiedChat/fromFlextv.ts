// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/unifiedChat/fromFlextv.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { randomUUID } from "node:crypto";
import type { FlextvEvent } from "../intake/eventMessage.ts";
import { LINE_TEXT_MAX, type ChatAuthorRole, type ChatLine, type Platform } from "./types.ts";

/**
 * FLEXTV 본체가 `/event/message`로 보내는 `chat` 이벤트 → 통합 채팅 한 줄.
 * data 모양(FLEXTV `server/datasources/flexhp` sendChat): `{type, mid, level, nick, msg, icoUrl, userLevel, ranking, platform, ytMessageId}`.
 * - `platform`: 없음 · `flex` = FLEXTV 시청자 / `youtube` = FLEXTV가 유튜브 채팅 가져오기로 받아 넘긴 줄(닉네임 앞에 `[YT] `, `ytMessageId` = 유튜브 원본 메시지 id)
 * - `msg`: 글자, 또는 유튜브 줄의 런 배열 `[{type:'text'|'image', msg}]` (이미지는 글자로 바꿀 수 없어 뺍니다)
 * - `level`: FLEXTV 등급 코드. `b` 방송자 · `m` 매니저만 역할로 옮기고 나머지는 구독자(MEMBER)로 둡니다
 * 유튜브 줄은 `YOUTUBE:{ytMessageId}`가 id라 같은 메시지가 두 번 와도 한 번만 남습니다. FLEXTV 줄은 이벤트에 고유 ID가 없어
 * (docs/api-design/15 §15.4-2) 도우미가 새 id를 붙입니다 — FLEXTV 줄끼리는 중복을 거르지 못합니다.
 */

const YT_PREFIX = "[YT] ";
const NAME_MAX = 60;
const EXTERNAL_ID_MAX = 128;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const clip = (text: string, max: number): string => Array.from(text).slice(0, max).join("");

/** `msg`(글자 또는 런 배열) → 한 줄 글. 비면 null */
export function textOfMessage(value: unknown): string | null {
  let text = "";
  if (typeof value === "string") text = value;
  else if (Array.isArray(value)) {
    text = value
      .map((run) => (typeof run === "string" ? run : isRecord(run) && run.type !== "image" && typeof run.msg === "string" ? run.msg : ""))
      .join("");
  }
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed === "" ? null : clip(trimmed, LINE_TEXT_MAX);
}

function platformOf(value: unknown): Platform | null {
  if (value === undefined || value === null || value === "" || value === "flex") return "FLEXTV";
  return value === "youtube" ? "YOUTUBE" : null;
}

function rolesOf(platform: Platform, level: unknown): ChatAuthorRole[] {
  if (platform !== "FLEXTV") return [];
  if (level === "b") return ["OWNER"];
  if (level === "m") return ["MODERATOR"];
  return [];
}

const idText = (value: unknown, max: number): string => (typeof value === "string" || typeof value === "number" ? String(value).trim().slice(0, max) : "");

/** 읽을 수 없으면(글이 비었거나 모르는 platform) null — 호출하는 쪽이 건너뜁니다 */
export function lineFromFlextvChat(event: FlextvEvent, now: number, newId: () => string = randomUUID): ChatLine | null {
  if (event.type !== "chat") return null;
  const { data } = event;
  const platform = platformOf(data.platform);
  const text = textOfMessage(data.msg);
  if (platform === null || text === null) return null;

  const rawName = typeof data.nick === "string" ? data.nick.trim() : "";
  const name = clip(platform === "YOUTUBE" && rawName.startsWith(YT_PREFIX) ? rawName.slice(YT_PREFIX.length) : rawName, NAME_MAX);
  const ytId = platform === "YOUTUBE" ? idText(data.ytMessageId, EXTERNAL_ID_MAX) : "";
  const externalMessageId = ytId !== "" ? ytId : newId();
  return {
    id: `${platform}:${externalMessageId}`,
    platform,
    externalMessageId,
    author: { id: idText(data.mid, 64), name: name === "" ? "익명" : name, roles: rolesOf(platform, data.level) },
    text,
    at: now,
    ...(platform === "YOUTUBE" ? { viaYoutube: true } : {}),
    hidden: null
  };
}
