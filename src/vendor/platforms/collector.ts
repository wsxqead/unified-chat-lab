// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/collector.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import type { Logger } from "../logger.ts";
import type { ChatLine } from "../unifiedChat/types.ts";
import type { EioConnector } from "./eioClient.ts";
import type { QuotaGuard } from "./runtime.ts";
import type { TokenSource } from "./tokenSource.ts";
import type { HttpFn, LinkablePlatform, LinkStatus } from "./types.ts";

/** 수집기 하나가 받는 환경. 수집기는 신호(signal)가 오면 끝나고, 다시 시도할 오류는 던집니다(manager가 쉬었다 다시 부름) */
export type CollectorEnv = {
  connection: { memberUid: string; memberMid: string; platform: LinkablePlatform; channelId: string };
  tokens: TokenSource;
  http: HttpFn;
  connect: EioConnector;
  quota: QuotaGuard;
  /** 줄을 통합 채팅(Redis · realtime)에 넣는다 — 같은 id는 한 번만 남는다 */
  sink(line: ChatLine): Promise<void>;
  report(status: LinkStatus, error?: string | null): Promise<void>;
  signal: AbortSignal;
  now(): number;
  logger: Logger;
  youtubeMinPollMs: number;
};
export type Collector = (env: CollectorEnv) => Promise<void>;

/** 외부 요청에 거는 시간 제한(+ 연결 해제 신호) */
export const withTimeout = (signal: AbortSignal, ms = 15_000): AbortSignal => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
