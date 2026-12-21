import { randomBytes } from "node:crypto";
import { PLATFORMS, type ChatLine, type Platform } from "../vendor/unifiedChat/types.ts";

/**
 * 모의 이벤트 생성기. **실제 연동이 아닙니다** — 화면(피드 · 필터 · 후원 표시)을 확인하려고 같은 줄 규격(ChatLine)으로 만든 가짜 줄이고,
 * 피드에 `MOCK`(source)으로 들어가 실제 줄과 구분해 표시됩니다. 줄 id 는 `{PLATFORM}:mock-…`, 후원 · 구독도 같은 접두사입니다.
 */
export type MockKind = "CHAT" | "DONATION" | "SUBSCRIPTION";
const NAMES = ["하늘별", "민트초코", "콩이아빠", "새벽감성", "고래밥", "라일락", "체리콕", "구름빵"];
const CHATS = ["안녕하세요!", "오늘 방송 재밌어요 ㅋㅋ", "ㅎㅇㅎㅇ", "이거 어떻게 하는 거예요?", "와 대박", "화면 잘 보여요", "ㅋㅋㅋㅋㅋ", "응원합니다 🔥"];
const DONATION_TEXTS = ["맛있는 거 사드세요!", "항상 응원해요", "", "첫 후원이에요 :)"];
/** 후원 단위: 플랫폼 단위 그대로(서로 환산하지 않음). FLEXTV · 투네이션의 단위는 확인되지 않아 모의에서도 FLEXTV · KRW 로만 표시 */
const UNIT: Record<Platform, string> = { FLEXTV: "FLEXTV", YOUTUBE: "KRW", CHZZK: "CHZZK_CHEESE", SOOP: "SOOP_BALLOON", TOONATION: "TOONATION_CASH" };
const AMOUNTS: Record<Platform, number[]> = { FLEXTV: [10, 50, 100, 500], YOUTUBE: [1000, 5000, 10000], CHZZK: [100, 500, 1000, 5000], SOOP: [10, 100, 500, 1000], TOONATION: [1000, 3000, 5000, 10000] };

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;
export const isPlatform = (v: unknown): v is Platform => typeof v === "string" && (PLATFORMS as readonly string[]).includes(v);

export function mockLine(platform: Platform, kind: MockKind, opts: { text?: string; amount?: number; name?: string; months?: number } = {}, now: number = Date.now()): ChatLine {
  const externalMessageId = `mock-${now.toString(36)}-${randomBytes(3).toString("hex")}`;
  const name = (opts.name ?? pick(NAMES)).slice(0, 40);
  const base = { platform, externalMessageId, author: { id: `mock-user-${name}`, name, roles: ["MEMBER" as const] }, at: now, hidden: null };
  if (kind === "DONATION") {
    const value = Number.isFinite(opts.amount) && (opts.amount ?? 0) > 0 ? Math.trunc(opts.amount!) : pick(AMOUNTS[platform]);
    return { ...base, id: `${platform}:${externalMessageId}`, text: (opts.text ?? pick(DONATION_TEXTS)).slice(0, 200), kind, donation: { value, unit: UNIT[platform] } };
  }
  if (kind === "SUBSCRIPTION") return { ...base, id: `${platform}:${externalMessageId}`, text: "", kind, subscription: { months: opts.months ?? 1 } };
  return { ...base, id: `${platform}:${externalMessageId}`, text: (opts.text ?? pick(CHATS)).slice(0, 200) };
}

export function randomMock(platforms: readonly Platform[]): ChatLine {
  const platform = pick(platforms);
  const roll = Math.random();
  return mockLine(platform, roll < 0.8 ? "CHAT" : roll < 0.95 ? "DONATION" : "SUBSCRIPTION");
}
