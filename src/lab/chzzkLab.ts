import { createHash } from "node:crypto";
import type { Collector, CollectorEnv } from "../vendor/platforms/collector.ts";
import { chzzkCollector, asPayload } from "../vendor/platforms/chzzk.ts";
import { CHZZK_API } from "../vendor/platforms/providers.ts";
import { LINE_TEXT_MAX, type ChatLine } from "../vendor/unifiedChat/types.ts";

/**
 * 치지직 수집기 + 후원(DONATION) — **원본 chzzkCollector 는 그대로 쓰고**, 주입 지점(http · connect)만 감싸 후원을 더한다.
 * 1) 원본이 `subscribe/chat` 구독에 성공하면 같은 sessionKey 로 `subscribe/donation` 도 요청(실패해도 채팅 수집은 계속)
 * 2) 소켓 `DONATION` 이벤트(원본은 무시함)를 줄(kind DONATION, 단위 CHZZK_CHEESE)로 만든다
 * **미확인 부분(켜기 전에 실제 후원으로 확인):** 후원 구독 경로, DONATION payload 의 필드 이름. 원본 문서 메모는 이벤트 종류(CHAT · DONATION · SUBSCRIPTION)까지만 확인했다.
 * 그래서 CHZZK_DONATION=on 일 때만 동작하고, 필드는 느슨하게 읽으며(없으면 줄을 만들지 않음), 원문은 디버그 화면에 남는다.
 */
type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

export function chzzkLineFromDonation(payload: Rec, now: number): ChatLine | null {
  const amount = Number(text(payload.payAmount));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const donor = text(payload.donatorChannelId);
  const message = text(payload.donationText).trim();
  const hash = createHash("sha1").update(`${message}|${amount}`).digest("hex").slice(0, 10);
  const externalMessageId = `donation:${donor || "anonymous"}:${amount}:${hash}:${Math.floor(now / 1000)}`;
  return {
    id: `CHZZK:${externalMessageId}`,
    platform: "CHZZK",
    externalMessageId,
    author: { id: donor, name: text(payload.donatorNickname) || "익명", roles: ["MEMBER"] },
    text: Array.from(message).slice(0, LINE_TEXT_MAX).join(""),
    kind: "DONATION",
    donation: { value: amount, unit: "CHZZK_CHEESE" },
    at: now,
    hidden: null
  };
}

export const isDonationEvent = (name: string, payload: Rec): boolean => name === "DONATION" || (text(payload.donatorChannelId) !== "" && payload.payAmount !== undefined);

export function chzzkLabCollector(options: { donation: boolean }): Collector {
  if (!options.donation) return chzzkCollector;
  return (env: CollectorEnv) => {
    const http: CollectorEnv["http"] = async (url, init) => {
      const res = await env.http(url, init);
      const match = /^(.*\/open\/v1\/sessions\/events\/)subscribe\/chat(\?.*)$/.exec(url);
      if (match && init?.method === "POST" && res.ok) {
        // 원본이 채팅 구독에 성공한 뒤 같은 세션으로 후원도 구독. 오류는 로그만 남기고 삼킨다
        env
          .http(`${match[1]}subscribe/donation${match[2]}`, { method: "POST", headers: init.headers, signal: env.signal })
          .then((r) => (r.ok ? env.logger.info("chzzk donation subscribed", { platform: "CHZZK" }) : env.logger.error("chzzk donation subscribe failed", { platform: "CHZZK", status: r.status })))
          .catch((error: unknown) => env.logger.error("chzzk donation subscribe failed", { platform: "CHZZK", message: error instanceof Error ? error.message : String(error) }));
      }
      return res;
    };
    const connect: CollectorEnv["connect"] = (url, handlers) =>
      env.connect(url, {
        ...handlers,
        onEvent(name, data) {
          const payload = asPayload(data);
          if (isDonationEvent(name, payload)) {
            const line = chzzkLineFromDonation(payload, env.now());
            if (line) env.sink(line).catch((error: unknown) => env.logger.error("chzzk donation sink failed", { platform: "CHZZK", message: error instanceof Error ? error.message : String(error) }));
            else env.logger.error("chzzk donation 이벤트를 줄로 만들지 못했어요(필드 확인 필요, 디버그 화면 참고)", { platform: "CHZZK" });
            return;
          }
          handlers.onEvent(name, data);
        }
      });
    return chzzkCollector({ ...env, http, connect });
  };
}

export { CHZZK_API };
