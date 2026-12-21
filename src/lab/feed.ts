import { FEED_MAX, type ChatLine, type Platform } from "../vendor/unifiedChat/types.ts";

/**
 * 통합 피드(메모리). 회사 Redis 의 최근 300줄 저장소를 대신한다 — 같은 id 는 한 번만, 최근 FEED_MAX 줄만 유지, 재시작하면 비워진다.
 * source: REAL = 실제 플랫폼 수집기 · FLEXTV 본체 이벤트 수신으로 들어온 줄, MOCK = 모의(시뮬레이터) 줄. 화면이 MOCK 을 따로 표시한다.
 */
export type LineSource = "REAL" | "MOCK";
/** test: 플랫폼이 테스트 알림으로 표시한 줄(실제 후원이 아님). source 와 별개 — 수집은 실제 연결(REAL)로 받았지만 내용은 테스트 */
export type FeedEntry = { seq: number; source: LineSource; line: ChatLine; test?: boolean };

export type Feed = {
  add(line: ChatLine, source: LineSource, opts?: { test?: boolean }): boolean;
  list(): FeedEntry[];
  clear(source?: LineSource): void;
  count(): Record<Platform, { real: number; mock: number }>;
  subscribe(fn: (entry: FeedEntry) => void): () => void;
};

export function createFeed(max = FEED_MAX): Feed {
  const entries: FeedEntry[] = [];
  const ids = new Set<string>();
  const listeners = new Set<(entry: FeedEntry) => void>();
  let seq = 0;
  return {
    add(line, source, opts) {
      if (ids.has(line.id)) return false;
      ids.add(line.id);
      const entry: FeedEntry = { seq: ++seq, source, line, ...(opts?.test ? { test: true } : {}) };
      entries.push(entry);
      while (entries.length > max) ids.delete(entries.shift()!.line.id);
      for (const fn of listeners) fn(entry);
      return true;
    },
    list: () => entries.slice(),
    clear(source) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (source === undefined || entries[i]!.source === source) {
          ids.delete(entries[i]!.line.id);
          entries.splice(i, 1);
        }
      }
    },
    count() {
      const out = { FLEXTV: { real: 0, mock: 0 }, YOUTUBE: { real: 0, mock: 0 }, CHZZK: { real: 0, mock: 0 }, SOOP: { real: 0, mock: 0 }, TOONATION: { real: 0, mock: 0 } } as Record<Platform, { real: number; mock: number }>;
      for (const e of entries) out[e.line.platform][e.source === "REAL" ? "real" : "mock"]++;
      return out;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
}
