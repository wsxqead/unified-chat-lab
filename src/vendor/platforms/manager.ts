// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/manager.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { randomUUID } from "node:crypto";
import type { Logger } from "../logger.ts";
import type { ChatLine } from "../unifiedChat/types.ts";
import { chzzkCollector } from "./chzzk.ts";
import type { Collector } from "./collector.ts";
import type { ConnectionStore } from "./connectionStore.ts";
import type { CredentialBox } from "./credentialBox.ts";
import type { EioConnector } from "./eioClient.ts";
import type { OAuthProvider } from "./providers.ts";
import { inBatches, repeatUntilAborted, type LeaseStore, type QuotaGuard } from "./runtime.ts";
import { tokenSource } from "./tokenSource.ts";
import { QuotaExceededError, ReauthRequiredError, type HttpFn, type LinkablePlatform, type LinkStatus } from "./types.ts";
import { youtubeCollector } from "./youtube.ts";

/**
 * 수집 관리자: 저장된 연결마다 수집기를 하나씩 돌립니다. 이 모듈이 "연결 상태 · 자동 재연결 · 중복 수집 방지"를 맡습니다.
 * - 중복 수집 방지: 연결마다 Redis 임대(SET NX PX)를 잡은 인스턴스만 수집합니다. 임대는 주기적으로 연장하고, 잃으면(다른 서버가 잡음 등) 스스로 멈춥니다.
 *   줄 단계에서는 같은 줄 id를 Redis가 한 번만 받아 줍니다(FeedStore HSETNX) — 임대가 겹치는 순간이 생겨도 화면에 같은 줄이 두 번 나오지 않습니다.
 * - 자동 재연결: 오류가 나면 5초부터 두 배씩(최대 5분, 흔들림 포함) 쉬었다 다시 붙습니다. 한 번 붙어 60초 넘게 버텼으면 간격을 처음으로 되돌립니다.
 * - 다시 연결해야 하는 오류(토큰 철회 · 만료)는 REAUTH로 표시하고 멈춥니다. 할당량 소진은 QUOTA로 표시하고 10분 뒤 다시 확인합니다.
 * - 연결을 끊거나(행 삭제) 수집을 끄면(collect_enabled=0) 같은 서버는 바로, 다른 서버는 임대 점검(20초) 때 멈추고 임대를 풀어 줍니다.
 * - 수집을 꺼 둔 연결 · 다시 인증이 필요한 연결(REAUTH)은 시작 대상에서 빠집니다(5분 안에 같은 실패를 되풀이하지 않게).
 * - 플랫폼마다 수집기가 따로라 한 플랫폼의 장애 · 규격 변경은 그 연결만 멈추고 다른 플랫폼과 통합 채팅에는 번지지 않습니다.
 */
export type ManagerDeps = {
  store: ConnectionStore;
  box: CredentialBox;
  providers: Partial<Record<LinkablePlatform, OAuthProvider>>;
  leases: LeaseStore;
  quota: QuotaGuard;
  http: HttpFn;
  connect: EioConnector;
  /** 줄을 통합 채팅에 넣는다 */
  ingest(memberUid: string, memberMid: string, line: ChatLine): Promise<unknown>;
  logger: Logger;
  now?: () => number;
  /** 시험에서 시간을 줄이기 위해 바꿀 수 있는 값 */
  timing?: Partial<Timing>;
  collectors?: Partial<Record<LinkablePlatform, Collector>>;
  youtubeMinPollMs?: number;
  maxCollectors?: number;
};

export type Timing = { syncMs: number; leaseTtlMs: number; leaseRenewMs: number; backoffStartMs: number; backoffMaxMs: number; stableMs: number; quotaWaitMs: number };
export const DEFAULT_TIMING: Timing = { syncMs: 30_000, leaseTtlMs: 60_000, leaseRenewMs: 20_000, backoffStartMs: 5_000, backoffMaxMs: 300_000, stableMs: 60_000, quotaWaitMs: 600_000 };

export type CollectorManager = {
  start(): void;
  /** 저장된 연결을 지금 훑어 시작하지 않은 것을 시작 */
  sync(): Promise<void>;
  /** 이 서버에서 도는 해당 연결 수집을 멈추고, 수집기가 끝나 임대까지 풀릴 때까지 기다린다(연결 해제 · 수집 끄기 · 계정 바꾸기 때) */
  stopLocal(memberUid: string, platform: LinkablePlatform): Promise<void>;
  running(): string[];
  stop(): Promise<void>;
};

const keyOf = (uid: string, platform: string): string => `${platform}:${uid}`;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function collectorManager(deps: ManagerDeps): CollectorManager {
  const timing: Timing = { ...DEFAULT_TIMING, ...deps.timing };
  const now = deps.now ?? Date.now;
  const collectors: Record<LinkablePlatform, Collector> = { YOUTUBE: youtubeCollector, CHZZK: chzzkCollector, ...deps.collectors };
  const maxCollectors = deps.maxCollectors ?? 500;
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const runConnection = async (memberUid: string, platform: LinkablePlatform): Promise<void> => {
    const provider = deps.providers[platform];
    const leaseToken = randomUUID();
    if (!provider || !(await deps.leases.acquire(memberUid, platform, leaseToken, timing.leaseTtlMs))) return;
    const controller = new AbortController();
    const entry = { controller, done: Promise.resolve() };
    active.set(keyOf(memberUid, platform), entry);
    let lastStatus: LinkStatus | null = null;
    let lastError: string | null = null;
    const report = async (status: LinkStatus, error: string | null = null): Promise<void> => {
      if (status === lastStatus && error === lastError) return;
      lastStatus = status;
      lastError = error;
      await deps.store.setStatus(memberUid, platform, status, error);
    };
    // 임대 연장 + 연결이 지워졌는지 확인(다른 서버에서 연결을 끊은 경우)
    const watch = setInterval(() => {
      void (async () => {
        const kept = await deps.leases.renew(memberUid, platform, leaseToken, timing.leaseTtlMs).catch(() => false);
        const row = kept ? await deps.store.get(memberUid, platform).catch(() => undefined) : null;
        // 임대를 잃었거나, 연결이 지워졌거나, 수집이 꺼졌으면(다른 서버에서 한 일 포함) 멈춘다. 읽기 오류(undefined)일 때는 계속
        if (!kept || row === null || (row !== undefined && !row.collectEnabled)) controller.abort();
      })();
    }, timing.leaseRenewMs);

    entry.done = (async () => {
      let failures = 0;
      try {
        const first = await deps.store.get(memberUid, platform);
        if (!first || !first.collectEnabled) return;
        const tokens = tokenSource({ memberUid, platform }, { store: deps.store, box: deps.box, provider, now, logger: deps.logger });
        const connection = { memberUid, memberMid: first.memberMid, platform, channelId: first.channelId };
        await report("CONNECTING");
        await repeatUntilAborted(async () => {
          const startedAt = now();
          try {
            await collectors[platform]({
              connection,
              tokens,
              http: deps.http,
              connect: deps.connect,
              quota: deps.quota,
              sink: async (line) => void (await deps.ingest(memberUid, first.memberMid, line)),
              report,
              signal: controller.signal,
              now,
              logger: deps.logger,
              youtubeMinPollMs: deps.youtubeMinPollMs ?? 5_000
            });
            return 0;
          } catch (error) {
            if (controller.signal.aborted) return 0;
            if (error instanceof ReauthRequiredError) {
              await report("REAUTH", error.message);
              controller.abort();
              return 0;
            }
            if (error instanceof QuotaExceededError) {
              await report("QUOTA", error.message);
              return timing.quotaWaitMs;
            }
            failures = now() - startedAt > timing.stableMs ? 1 : failures + 1;
            const wait = Math.min(timing.backoffMaxMs, timing.backoffStartMs * 2 ** (failures - 1));
            // 오류 문구는 방송자 화면에 보이므로 토큰 · 응답 본문 없이 짧은 설명만
            await report("RECONNECTING", messageOf(error));
            deps.logger.error("unichat collector failed", { platform, message: messageOf(error).slice(0, 120), retryInMs: wait });
            return wait + Math.floor(Math.random() * Math.min(1000, wait / 4));
          }
        }, controller.signal);
      } catch (error) {
        deps.logger.error("unichat collector stopped", { platform, message: messageOf(error).slice(0, 120) });
        await report("ERROR", "수집을 시작하지 못했어요.").catch(() => undefined);
      } finally {
        clearInterval(watch);
        active.delete(keyOf(memberUid, platform));
        await deps.leases.release(memberUid, platform, leaseToken).catch(() => undefined);
      }
    })();
  };

  const sync = async (): Promise<void> => {
    if (stopped) return;
    const keys = await deps.store.listKeys();
    const todo = keys.filter((k) => !active.has(keyOf(k.memberUid, k.platform))).slice(0, Math.max(0, maxCollectors - active.size));
    // 임대 잡기는 한 번에 10개씩만 (Redis에 무제한 동시 요청을 보내지 않음)
    await inBatches(todo, 10, (k) => runConnection(k.memberUid, k.platform));
  };

  return {
    start() {
      if (timer) return;
      const tick = (): void => {
        sync().catch((error: unknown) => deps.logger.error("unichat collector sync failed", { message: messageOf(error).slice(0, 120) }));
      };
      timer = setInterval(tick, timing.syncMs);
      tick();
    },
    sync,
    async stopLocal(memberUid, platform) {
      const entry = active.get(keyOf(memberUid, platform));
      if (!entry) return;
      entry.controller.abort();
      await entry.done;
    },
    running: () => [...active.keys()],
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      const all = [...active.values()];
      all.forEach((e) => e.controller.abort());
      await Promise.allSettled(all.map((e) => e.done));
    }
  };
}
