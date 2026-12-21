import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { QuotaGuard } from "../vendor/platforms/runtime.ts";

/**
 * YouTube Data API 호출량 · 예상 할당량 사용 기록(이 PC 의 lab 이 보낸 호출만 센다 — 같은 GCP 프로젝트의 다른 사용분 · 실제 Google 집계와 다를 수 있다).
 * 호출 비용(units)은 공식 문서 determine_quota_cost 표(2026-12 확인: insert 20 · list 5 · liveBroadcasts.list 1)이고, 실제 계정의 Cloud Console 사용량과 대조해 확인해야 한다.
 * 하루는 태평양시 자정에 넘어간다(Google 의 초기화 기준). 재시작해도 이어지게 파일에 남긴다(비밀 없음).
 */
export const COST = { BROADCASTS_LIST: 1, CHAT_LIST: 5, CHAT_INSERT: 20 } as const;
const LABELS: Record<string, string> = { "1": "liveBroadcasts.list", "5": "liveChatMessages.list", "20": "liveChatMessages.insert" };

type Day = { day: string; units: number; calls: Record<string, number>; denied: number };
export type UsageSnapshot = { day: string; budget: number; units: number; remaining: number; denied: number; calls: { label: string; units: number; count: number; subtotal: number }[] };

const pacificDay = (ms: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(ms));

export function createUsageTracker(file: string | null, budget: number, now: () => number = Date.now) {
  const fresh = (): Day => ({ day: pacificDay(now()), units: 0, calls: {}, denied: 0 });
  const load = (): Day => {
    if (!file) return fresh();
    try {
      const d = JSON.parse(readFileSync(file, "utf8")) as Day;
      return d.day === pacificDay(now()) && typeof d.units === "number" ? { day: d.day, units: d.units, calls: d.calls ?? {}, denied: d.denied ?? 0 } : fresh();
    } catch {
      return fresh();
    }
  };
  let cur = load();
  let lastSave = 0;
  const save = (force = false): void => {
    if (!file || (!force && now() - lastSave < 2000)) return;
    lastSave = now();
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(cur));
    } catch {
      /* 기록 실패는 동작에 영향 없음 */
    }
  };
  const roll = (): void => {
    if (cur.day !== pacificDay(now())) cur = fresh();
  };
  const quota: QuotaGuard = {
    async take(units) {
      roll();
      if (cur.units + units > budget) {
        cur.denied++;
        save();
        return false;
      }
      cur.units += units;
      cur.calls[String(units)] = (cur.calls[String(units)] ?? 0) + 1;
      save(units >= COST.CHAT_INSERT);
      return true;
    }
  };
  return {
    quota,
    flush: () => save(true),
    snapshot(): UsageSnapshot {
      roll();
      return {
        day: cur.day,
        budget,
        units: cur.units,
        remaining: Math.max(0, budget - cur.units),
        denied: cur.denied,
        calls: Object.entries(cur.calls).map(([u, count]) => ({ label: LABELS[u] ?? `${u} units 호출`, units: Number(u), count, subtotal: Number(u) * count }))
      };
    }
  };
}
export type UsageTracker = ReturnType<typeof createUsageTracker>;
