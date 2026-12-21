import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { HttpError } from "../vendor/errors.ts";
import type { ChatLine } from "../vendor/unifiedChat/types.ts";
import { CHAT_TEXT_MAX, type SendFailure, type SendResult } from "./youtubeSend.ts";
import { COST } from "./youtubeUsage.ts";

/**
 * FLEXTV 채팅 매니저(명령어 자동 응답 · 타이머 메시지)를 YouTube 에도 보내 보는 검증용 봇 로직.
 * 안전 장치(기본값은 전부 꺼짐):
 * - 자동 응답 · 타이머는 시작할 때마다 꺼진 상태. 사용자가 화면에서 명시적으로 켠다(설정 목록만 파일에 남고 켜짐 상태는 남기지 않음).
 * - 봇 자신의 메시지에 반복 응답 금지: ① 보낸 메시지 id(insert 응답)와 같은 줄 ② 직전에 보낸 글과 같은 글을 본인 계정이 쓴 줄 ③ 켠 시각 이전 줄(과거 기록) ④ 이미 처리한 줄
 * - 응답 간격: 명령어별 쿨다운 + 전체 최소 간격 + 분당 상한. 타이머는 최소 30초.
 * - 연속 실패(권한 · 인증 · 채팅 종료 · 할당량)는 자동 응답 · 타이머를 스스로 끈다.
 * - YouTube 의 발송 속도 제한(rateLimitExceeded, 계정 단위)이 오면 자동 발송을 60초 쉰다(직접 발송은 막지 않음).
 */
export type SendMode = "OFF" | "OFFICIAL_API" | "UNOFFICIAL_SESSION";
export type BotCommand = { id: string; trigger: string; response: string; enabled: boolean; cooldownSec: number };
export type BotTimer = { id: string; text: string; intervalSec: number; enabled: boolean };
export type SendKind = "DIRECT" | "COMMAND" | "TIMER";
export type SendLog = { seq: number; at: number; kind: SendKind; ok: boolean; status: number; code: SendFailure | "OK"; reason: string; message: string; units: number; preview: string };

export const MIN_TIMER_SEC = 30;
const MAX_COMMANDS = 30;
const MAX_TIMERS = 10;
const LOG_MAX = 100;
const SENT_MEMORY_MS = 180_000;
const AUTO_STOP_AFTER_FAILS = 3;
const RATE_BACKOFF_MS = 60_000;
/** 자동 중지를 부르는 실패(고쳐질 때까지 다시 해도 소용없는 것) */
const FATAL: ReadonlySet<SendFailure> = new Set(["NO_SCOPE", "AUTH", "CHAT_ENDED", "QUOTA_API", "QUOTA_BUDGET", "FORBIDDEN", "NO_CONNECTION"]);

export const MODES: { id: SendMode; label: string; available: boolean; note: string }[] = [
  { id: "OFF", label: "발송 안 함", available: true, note: "수집만 합니다(기본)." },
  { id: "OFFICIAL_API", label: "공식 API (OAuth · 방송자 본인 채널 명의)", available: true, note: "liveChatMessages.insert. youtube.force-ssl 추가 동의 필요, 호출당 20 units." },
  { id: "UNOFFICIAL_SESSION", label: "비공식 (로그인 세션 · InnerTube)", available: false, note: "구현하지 않음 — 로그인 쿠키 · 세션 값을 추출해 써야 하고 YouTube 이용 정책상 허용 근거가 없어 검증 대상에서 제외했습니다(docs/YOUTUBE-CHAT-SEND.md)." }
];

type Persisted = { mode: SendMode; commands: BotCommand[]; timers: BotTimer[]; respondToOwner: boolean };
type Deps = {
  send(text: string): Promise<SendResult>;
  ownChannelId(): string | null;
  now?: () => number;
  file?: string | null;
  onChange?: () => void;
  log?: (message: string) => void;
};

const norm = (s: string): string => s.trim().replace(/\s+/g, " ");

export function createYoutubeBot(deps: Deps) {
  const now = deps.now ?? Date.now;
  let mode: SendMode = "OFF";
  let commands: BotCommand[] = [];
  let timers: BotTimer[] = [];
  let respondToOwner = true;
  let autoReply = { enabled: false, since: 0 };
  let timerRun: { running: boolean; startedAt: number } = { running: false, startedAt: 0 };
  const lastTimerAt = new Map<string, number>();
  const lastCmdAt = new Map<string, number>();
  let lastAutoAt = -Infinity;
  const autoSentAt: number[] = [];
  const sentIds = new Set<string>();
  const recentSent: { text: string; at: number }[] = [];
  const seen = new Set<string>();
  let consecutiveFails = 0;
  let pausedUntil = 0;
  const logs: SendLog[] = [];
  let seq = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  const MAX_PER_MIN = 6;
  const GLOBAL_GAP_MS = 3000;

  if (deps.file) {
    try {
      const p = JSON.parse(readFileSync(deps.file, "utf8")) as Partial<Persisted>;
      if (p.mode === "OFF" || p.mode === "OFFICIAL_API") mode = p.mode;
      if (Array.isArray(p.commands)) commands = p.commands.filter(validCommand).slice(0, MAX_COMMANDS);
      if (Array.isArray(p.timers)) timers = p.timers.filter(validTimer).slice(0, MAX_TIMERS);
      if (typeof p.respondToOwner === "boolean") respondToOwner = p.respondToOwner;
    } catch {
      /* 처음 */
    }
  }
  function validCommand(c: unknown): c is BotCommand {
    const x = c as BotCommand;
    return typeof x?.id === "string" && typeof x.trigger === "string" && x.trigger.trim() !== "" && typeof x.response === "string" && typeof x.enabled === "boolean" && Number.isFinite(x.cooldownSec);
  }
  function validTimer(t: unknown): t is BotTimer {
    const x = t as BotTimer;
    return typeof x?.id === "string" && typeof x.text === "string" && x.text.trim() !== "" && Number.isFinite(x.intervalSec) && x.intervalSec >= MIN_TIMER_SEC && typeof x.enabled === "boolean";
  }
  const persist = (): void => {
    if (!deps.file) return;
    try {
      mkdirSync(dirname(deps.file), { recursive: true });
      writeFileSync(deps.file, JSON.stringify({ mode, commands, timers, respondToOwner } satisfies Persisted, null, 1));
    } catch {
      /* 저장 실패는 동작에 영향 없음 */
    }
  };
  const changed = (): void => deps.onChange?.();

  const stopAuto = (why: string): void => {
    const was = autoReply.enabled || timerRun.running;
    autoReply = { enabled: false, since: 0 };
    stopTimersInternal();
    if (was) deps.log?.(`자동 발송 중지: ${why}`);
    changed();
  };
  const record = (kind: SendKind, text: string, r: SendResult): SendResult => {
    logs.push({ seq: ++seq, at: now(), kind, ok: r.ok, status: r.status, code: r.ok ? "OK" : r.code, reason: r.ok ? "" : r.reason, message: r.ok ? "" : r.message, units: r.units, preview: Array.from(text).slice(0, 40).join("") });
    while (logs.length > LOG_MAX) logs.shift();
    if (r.ok) {
      if (r.id) {
        sentIds.add(r.id);
        if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value as string);
      }
      recentSent.push({ text: norm(text), at: now() });
      consecutiveFails = 0;
    } else if (r.code === "RATE_LIMIT" && r.reason !== "backoff") {
      pausedUntil = now() + RATE_BACKOFF_MS;
    } else if (kind !== "DIRECT" && FATAL.has(r.code) && ++consecutiveFails >= AUTO_STOP_AFTER_FAILS) {
      stopAuto(`${AUTO_STOP_AFTER_FAILS}회 연속 실패(${r.code})`);
    }
    changed();
    return r;
  };
  /** 보내기는 한 줄로 순서대로(동시에 여러 건을 쏘지 않는다) */
  const enqueue = (kind: SendKind, text: string): Promise<SendResult> => {
    queued++;
    const run = queue.then(async () => {
      try {
        if (mode !== "OFFICIAL_API") return record(kind, text, { ok: false, status: 0, code: "FORBIDDEN", reason: "modeOff", message: "발송 방식이 '공식 API' 가 아니에요.", units: 0 });
        if (kind !== "DIRECT" && now() < pausedUntil) return record(kind, text, { ok: false, status: 0, code: "RATE_LIMIT", reason: "backoff", message: `YouTube 발송 속도 제한 직후라 ${Math.ceil((pausedUntil - now()) / 1000)}초 더 쉬어요(보내지 않음).`, units: 0 });
        return record(kind, text, await deps.send(text));
      } finally {
        queued--;
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };

  function stopTimersInternal(): void {
    timerRun = { running: false, startedAt: 0 };
    lastTimerAt.clear();
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = null;
  }

  const bot = {
    async sendDirect(text: string): Promise<SendResult> {
      if (mode !== "OFFICIAL_API") throw new HttpError(409, "MODE_OFF", "발송 방식을 '공식 API' 로 선택해야 보낼 수 있어요.");
      return enqueue("DIRECT", text);
    },
    setMode(next: unknown): void {
      if (next === "UNOFFICIAL_SESSION") throw new HttpError(409, "NOT_ALLOWED", MODES[2]!.note);
      if (next !== "OFF" && next !== "OFFICIAL_API") throw new HttpError(400, "BAD_MODE", "알 수 없는 발송 방식이에요.");
      mode = next;
      if (mode === "OFF") stopAuto("발송 방식을 끔");
      persist();
      changed();
    },
    setCommands(items: unknown, opts: { respondToOwner?: boolean } = {}): void {
      if (!Array.isArray(items) || items.length > MAX_COMMANDS) throw new HttpError(400, "BAD_COMMANDS", `명령어는 최대 ${MAX_COMMANDS}개예요.`);
      const out: BotCommand[] = [];
      const triggers = new Set<string>();
      for (const raw of items) {
        const r = (raw ?? {}) as Record<string, unknown>;
        const trigger = norm(String(r.trigger ?? "")).toLowerCase();
        const response = String(r.response ?? "").trim();
        if (trigger === "" || Array.from(trigger).length > 40) throw new HttpError(400, "BAD_COMMANDS", "명령어는 1~40자여야 해요.");
        if (response === "" || Array.from(response).length > CHAT_TEXT_MAX) throw new HttpError(400, "BAD_COMMANDS", `응답은 1~${CHAT_TEXT_MAX}자여야 해요.`);
        if (triggers.has(trigger)) throw new HttpError(400, "BAD_COMMANDS", `명령어 '${trigger}' 가 중복이에요.`);
        triggers.add(trigger);
        const cd = Number(r.cooldownSec);
        out.push({ id: typeof r.id === "string" && r.id ? r.id : randomUUID().slice(0, 8), trigger, response, enabled: r.enabled !== false, cooldownSec: Number.isFinite(cd) ? Math.min(3600, Math.max(5, Math.round(cd))) : 30 });
      }
      commands = out;
      if (typeof opts.respondToOwner === "boolean") respondToOwner = opts.respondToOwner;
      persist();
      changed();
    },
    setTimers(items: unknown): void {
      if (!Array.isArray(items) || items.length > MAX_TIMERS) throw new HttpError(400, "BAD_TIMERS", `타이머는 최대 ${MAX_TIMERS}개예요.`);
      const out: BotTimer[] = [];
      for (const raw of items) {
        const r = (raw ?? {}) as Record<string, unknown>;
        const text = String(r.text ?? "").trim();
        const sec = Math.round(Number(r.intervalSec));
        if (text === "" || Array.from(text).length > CHAT_TEXT_MAX) throw new HttpError(400, "BAD_TIMERS", `타이머 글은 1~${CHAT_TEXT_MAX}자여야 해요.`);
        if (!Number.isFinite(sec) || sec < MIN_TIMER_SEC || sec > 86_400) throw new HttpError(400, "BAD_TIMERS", `발송 주기는 ${MIN_TIMER_SEC}초~24시간이에요(호출당 20 units 라 짧을수록 할당량을 빨리 써요).`);
        out.push({ id: typeof r.id === "string" && r.id ? r.id : randomUUID().slice(0, 8), text, intervalSec: sec, enabled: r.enabled !== false });
      }
      timers = out;
      persist();
      changed();
    },
    setAutoReply(enabled: boolean): void {
      if (enabled && mode !== "OFFICIAL_API") throw new HttpError(409, "MODE_OFF", "발송 방식을 '공식 API' 로 선택한 뒤 켤 수 있어요.");
      autoReply = enabled ? { enabled: true, since: now() } : { enabled: false, since: 0 };
      if (enabled) consecutiveFails = 0;
      changed();
    },
    startTimers(): void {
      if (mode !== "OFFICIAL_API") throw new HttpError(409, "MODE_OFF", "발송 방식을 '공식 API' 로 선택한 뒤 시작할 수 있어요.");
      if (!timers.some((t) => t.enabled)) throw new HttpError(409, "NO_TIMER", "켜진 타이머가 없어요.");
      lastTimerAt.clear();
      timerRun = { running: true, startedAt: now() };
      consecutiveFails = 0;
      if (tickTimer) clearInterval(tickTimer);
      tickTimer = setInterval(() => bot.tick(), 1000);
      tickTimer.unref?.();
      changed();
    },
    stopTimers(): void {
      stopTimersInternal();
      changed();
    },
    /** 1초마다(또는 시험에서 직접) 부른다 — 주기가 지난 타이머를 보낸다. 첫 발송은 시작 후 한 주기 뒤 */
    tick(): void {
      if (!timerRun.running || mode !== "OFFICIAL_API") return;
      const t = now();
      for (const timer of timers) {
        if (!timer.enabled) continue;
        const last = lastTimerAt.get(timer.id) ?? timerRun.startedAt;
        if (t - last < timer.intervalSec * 1000) continue;
        lastTimerAt.set(timer.id, t); // 실패해도 다음 주기까지 기다린다(몰아 보내지 않음)
        if (queued < 5) void enqueue("TIMER", timer.text);
      }
    },
    /** 수집된 YouTube 줄을 보고 명령어에 응답. 응답은 반드시 자기 메시지 필터를 거친다 */
    onLine(line: ChatLine): void {
      if (!autoReply.enabled || mode !== "OFFICIAL_API" || line.platform !== "YOUTUBE" || (line.kind ?? "CHAT") !== "CHAT") return;
      if (seen.has(line.id)) return;
      seen.add(line.id);
      if (seen.size > 2000) seen.delete(seen.values().next().value as string);
      if (line.at < autoReply.since) return; // 켜기 전 기록에는 응답하지 않는다
      if (bot.isOwnMessage(line)) return;
      const own = deps.ownChannelId();
      if (!respondToOwner && own !== null && line.author.id === own) return;
      const t = norm(line.text).toLowerCase();
      const cmd = commands.find((c) => c.enabled && (t === c.trigger || t.startsWith(`${c.trigger} `)));
      if (!cmd) return;
      const at = now();
      if (at - (lastCmdAt.get(cmd.id) ?? -Infinity) < cmd.cooldownSec * 1000) return;
      if (at - lastAutoAt < GLOBAL_GAP_MS) return;
      while (autoSentAt.length && at - autoSentAt[0]! > 60_000) autoSentAt.shift();
      if (autoSentAt.length >= MAX_PER_MIN) return;
      lastCmdAt.set(cmd.id, at);
      lastAutoAt = at;
      autoSentAt.push(at);
      if (queued < 5) void enqueue("COMMAND", cmd.response);
    },
    /** 봇이 보낸 줄인가: 보낸 id 와 같거나, 본인 계정이 직전에 보낸 글과 똑같이 쓴 줄 */
    isOwnMessage(line: ChatLine): boolean {
      if (sentIds.has(line.externalMessageId)) return true;
      const own = deps.ownChannelId();
      if (own === null || line.author.id !== own) return false;
      const t = now();
      const text = norm(line.text);
      return recentSent.some((s) => t - s.at <= SENT_MEMORY_MS && s.text === text);
    },
    state() {
      const t = now();
      while (recentSent.length && t - recentSent[0]!.at > SENT_MEMORY_MS) recentSent.shift();
      const active = timers.filter((x) => x.enabled);
      return {
        mode,
        modes: MODES,
        respondToOwner,
        autoReply: { enabled: autoReply.enabled, minGapSec: GLOBAL_GAP_MS / 1000, maxPerMin: MAX_PER_MIN },
        commands,
        timers: {
          running: timerRun.running,
          minIntervalSec: MIN_TIMER_SEC,
          items: timers.map((x) => ({ ...x, nextInSec: timerRun.running && x.enabled ? Math.max(0, Math.ceil(((lastTimerAt.get(x.id) ?? timerRun.startedAt) + x.intervalSec * 1000 - t) / 1000)) : null })),
          /** 타이머만의 하루 소비 추정(24시간 켜 둔다고 가정) */
          estimatedUnitsPerDay: active.reduce((sum, x) => sum + Math.floor(86_400 / x.intervalSec) * COST.CHAT_INSERT, 0)
        },
        queued,
        log: logs.slice().reverse()
      };
    },
    close(): void {
      stopTimersInternal();
    }
  };
  return bot;
}
export type YoutubeBot = ReturnType<typeof createYoutubeBot>;
