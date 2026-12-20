// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/runtime.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { redisKey } from "../data/redisKeys.ts";
import { lazyRedis, type RedisTarget } from "../data/redis.ts";
import type { Logger } from "../logger.ts";
import type { LinkablePlatform } from "./types.ts";

/** 수집기 공용 도구: 쉬었다 반복, 묶음 처리, 연결별 임대(중복 수집 방지), YouTube 하루 할당량 계수 */

/**
 * `step`을 끝없이 부르되 부른 사이를 `step`이 돌려준 ms만큼 쉽니다. 신호가 오면 바로 끝납니다.
 * `step`이 던지면 반복이 멈추고 그 오류로 끝납니다. (반복문 안 await 없이, 호출 연쇄도 쌓이지 않게 타이머로 잇습니다)
 */
export function repeatUntilAborted(step: () => Promise<number>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const stop = (): void => {
      stopped = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    const run = (): void => {
      if (stopped || signal.aborted) return stop();
      step().then(
        (delay) => {
          if (stopped || signal.aborted) return stop();
          timer = setTimeout(run, Math.max(0, delay));
        },
        (error: unknown) => {
          stopped = true;
          reject(error);
        }
      );
    };
    signal.addEventListener("abort", stop, { once: true });
    run();
  });
}

/** 한 번에 `size`개씩만 동시에 처리(DB · Redis · 외부 API에 무제한 동시 요청을 보내지 않음) */
export function inBatches<T>(items: readonly T[], size: number, work: (item: T) => Promise<unknown>): Promise<void> {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches.reduce<Promise<void>>((previous, batch) => previous.then(() => Promise.all(batch.map(work)).then(() => undefined)), Promise.resolve());
}

/** 연결(회원 × 플랫폼)마다 한 인스턴스만 수집하게 하는 임대. 여러 서버가 같은 연결을 동시에 수집해 중복 · 토큰 충돌이 나지 않게 합니다 */
export type LeaseStore = {
  acquire(memberUid: string, platform: LinkablePlatform, token: string, ttlMs: number): Promise<boolean>;
  /** 내 임대일 때만 연장. 잃었으면 false */
  renew(memberUid: string, platform: LinkablePlatform, token: string, ttlMs: number): Promise<boolean>;
  release(memberUid: string, platform: LinkablePlatform, token: string): Promise<void>;
  close(): Promise<void>;
};

const RENEW_SCRIPT = 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end';
const RELEASE_SCRIPT = 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

export function redisLeaseStore(target: RedisTarget, logger: Logger): LeaseStore {
  const connection = lazyRedis(target, logger, "unichat-lease");
  const key = (uid: string, platform: string): string => redisKey("unichat", "lease", platform, uid);
  return {
    async acquire(uid, platform, token, ttlMs) {
      return (await connection.get().set(key(uid, platform), token, "PX", ttlMs, "NX")) === "OK";
    },
    async renew(uid, platform, token, ttlMs) {
      return Number(await connection.get().eval(RENEW_SCRIPT, 1, key(uid, platform), token, String(ttlMs))) === 1;
    },
    async release(uid, platform, token) {
      await connection.get().eval(RELEASE_SCRIPT, 1, key(uid, platform), token);
    },
    close: () => connection.close()
  };
}

/** 시험용(한 프로세스 안) */
export function memoryLeaseStore(now: () => number = Date.now): LeaseStore {
  const held = new Map<string, { token: string; until: number }>();
  const k = (uid: string, platform: string): string => `${platform}:${uid}`;
  return {
    async acquire(uid, platform, token, ttlMs) {
      const cur = held.get(k(uid, platform));
      if (cur && cur.until > now()) return false;
      held.set(k(uid, platform), { token, until: now() + ttlMs });
      return true;
    },
    async renew(uid, platform, token, ttlMs) {
      const cur = held.get(k(uid, platform));
      if (!cur || cur.token !== token || cur.until <= now()) return false;
      cur.until = now() + ttlMs;
      return true;
    },
    async release(uid, platform, token) {
      if (held.get(k(uid, platform))?.token === token) held.delete(k(uid, platform));
    },
    close: async () => {}
  };
}

/**
 * YouTube Data API 하루 할당량 계수. 할당량은 앱(프로젝트) 단위로 모든 방송자가 나눠 씁니다(기본 10,000 units/day, 태평양시 자정 초기화).
 * 예산을 넘기는 호출은 보내지 않아 다른 방송자의 연결까지 막히는 일을 늦춥니다. 예산은 YOUTUBE_QUOTA_BUDGET.
 */
export type QuotaGuard = { take(units: number): Promise<boolean> };

const pacificDay = (ms: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(ms));

export function redisQuotaGuard(target: RedisTarget, logger: Logger, budget: number, now: () => number = Date.now): QuotaGuard & { close(): Promise<void> } {
  const connection = lazyRedis(target, logger, "unichat-quota");
  return {
    async take(units) {
      const key = redisKey("unichat", "quota", "youtube", pacificDay(now()));
      const redis = connection.get();
      const used = await redis.incrby(key, units);
      await redis.expire(key, 2 * 24 * 60 * 60);
      if (used <= budget) return true;
      await redis.decrby(key, units);
      return false;
    },
    close: () => connection.close()
  };
}

export function memoryQuotaGuard(budget: number, now: () => number = Date.now): QuotaGuard {
  const used = new Map<string, number>();
  return {
    async take(units) {
      const day = pacificDay(now());
      const next = (used.get(day) ?? 0) + units;
      if (next > budget) return false;
      used.set(day, next);
      return true;
    }
  };
}
