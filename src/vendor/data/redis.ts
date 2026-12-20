// [LAB SHIM] Redis 를 쓰지 않습니다. redisLeaseStore · redisQuotaGuard 를 부르면 바로 실패합니다(lab 은 부르지 않음).
export type RedisTarget = never;
export const lazyRedis = (): never => {
  throw new Error("unified-chat-lab 은 Redis 를 쓰지 않습니다.");
};
