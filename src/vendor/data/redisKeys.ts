// [LAB SHIM] Redis 없이 실행하기 위한 자리 채움. 원본 runtime.ts 가 import 하지만 lab 은 메모리 임대 · 할당량(memoryLeaseStore · memoryQuotaGuard)만 씁니다.
export const redisKey = (...parts: string[]): string => ["lab", ...parts].join(":");
