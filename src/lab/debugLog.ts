import type { Logger } from "../vendor/logger.ts";
import { maskPayload, maskText, maskValue } from "./mask.ts";

/** 수신 이벤트 디버그 기록 + 연결 상태 · 오류 로그. 모두 메모리(최근 N개)이고, 넣을 때 마스킹한다(원문은 보관하지 않음). */
export type DebugChannel = "socket" | "http" | "receiver" | "sink" | "mock";
export type DebugEntry = { seq: number; at: number; platform: string | null; channel: DebugChannel; name: string; summary: string; payload: unknown };
export type LogLevel = "info" | "error" | "state";
export type LogEntry = { seq: number; at: number; level: LogLevel; platform: string | null; message: string };

const PAYLOAD_MAX_CHARS = 6000;

export type DebugHub = {
  event(e: { platform: string | null; channel: DebugChannel; name: string; summary?: string; payload?: unknown; alreadyParsed?: boolean }): void;
  log(level: LogLevel, platform: string | null, message: string): void;
  events(): DebugEntry[];
  logs(): LogEntry[];
  clear(): void;
  logger: Logger;
  onEvent(fn: (e: DebugEntry) => void): () => void;
  onLog(fn: (e: LogEntry) => void): () => void;
};

export function createDebugHub(max = 300, now: () => number = Date.now): DebugHub {
  const events: DebugEntry[] = [];
  const logs: LogEntry[] = [];
  const evListeners = new Set<(e: DebugEntry) => void>();
  const logListeners = new Set<(e: LogEntry) => void>();
  let seq = 0;
  const log = (level: LogLevel, platform: string | null, message: string): void => {
    const entry: LogEntry = { seq: ++seq, at: now(), level, platform, message: maskText(message) };
    logs.push(entry);
    if (logs.length > max) logs.shift();
    for (const fn of logListeners) fn(entry);
  };
  return {
    event(e) {
      let payload = e.payload === undefined ? null : maskPayload(e.payload);
      const text = JSON.stringify(payload);
      if (text !== undefined && text.length > PAYLOAD_MAX_CHARS) payload = { truncated: true, preview: text.slice(0, PAYLOAD_MAX_CHARS) };
      const entry: DebugEntry = { seq: ++seq, at: now(), platform: e.platform, channel: e.channel, name: maskText(e.name), summary: maskText(e.summary ?? ""), payload };
      events.push(entry);
      if (events.length > max) events.shift();
      for (const fn of evListeners) fn(entry);
    },
    log,
    events: () => events.slice(),
    logs: () => logs.slice(),
    clear() {
      events.length = 0;
      logs.length = 0;
    },
    logger: {
      info: (message, detail) => log("info", typeof detail?.platform === "string" ? detail.platform : null, detail ? `${message} ${JSON.stringify(maskValue(detail))}` : message),
      error: (message, detail) => log("error", typeof detail?.platform === "string" ? detail.platform : null, detail ? `${message} ${JSON.stringify(maskValue(detail))}` : message)
    },
    onEvent(fn) {
      evListeners.add(fn);
      return () => evListeners.delete(fn);
    },
    onLog(fn) {
      logListeners.add(fn);
      return () => logListeners.delete(fn);
    }
  };
}
