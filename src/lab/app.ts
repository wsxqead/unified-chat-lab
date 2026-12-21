import { join } from "node:path";
import { credentialBox } from "../vendor/platforms/credentialBox.ts";
import { webSocketConnector, type EioConnector } from "../vendor/platforms/eioClient.ts";
import { platformLinkService, type PlatformLinkService } from "../vendor/platforms/linkService.ts";
import { collectorManager, type CollectorManager } from "../vendor/platforms/manager.ts";
import { chzzkProvider, googleProvider, type OAuthProvider } from "../vendor/platforms/providers.ts";
import { PLATFORM_SPECS, viewOf, type ConnectionView } from "../vendor/platforms/registry.ts";
import { memoryLeaseStore } from "../vendor/platforms/runtime.ts";
import { tokenSource } from "../vendor/platforms/tokenSource.ts";
import { LINKABLE_PLATFORMS, type HttpFn, type LinkablePlatform } from "../vendor/platforms/types.ts";
import { HttpError } from "../vendor/errors.ts";
import { PLATFORMS, type ChatLine, type Platform } from "../vendor/unifiedChat/types.ts";
import { BLOCKED_SLOTS, isBlockedPlatform } from "./blocked.ts";
import { chzzkLabCollector } from "./chzzkLab.ts";
import { youtubeLabCollector } from "./youtubeLab.ts";
import { createYoutubeBot, type YoutubeBot } from "./youtubeBot.ts";
import { createYoutubeSender, YOUTUBE_SEND_SCOPE } from "./youtubeSend.ts";
import { COST, createUsageTracker } from "./youtubeUsage.ts";
import { fetchPayload, isToonationTestLine, isWidgetUrl, type Trace, toonationCollector, toonationProvider, widgetFingerprint, wsConnector, WIDGET_NEVER_EXPIRES, type ToonConnector } from "./toonation.ts";
import type { LabConfig } from "./config.ts";
import { createDebugHub, type DebugHub } from "./debugLog.ts";
import { createFeed, type Feed } from "./feed.ts";
import { fileConnectionStore } from "./fileStore.ts";
import { createFlextvReceiver, type FlextvReceiver } from "./flextv.ts";
import { maskId } from "./mask.ts";
import { isPlatform, mockLine, randomMock, type MockKind } from "./mock.ts";
import { teeConnect, teeHttp } from "./tee.ts";

/** 한 사람(로컬 PC 사용자)만 쓰는 lab 이라 회원은 하나. 원본 서비스의 member_uid 격리 규칙은 그대로 동작한다 */
export const LAB_MEMBER = { memberUid: "lab-local", mid: "lab-local" } as unknown as Parameters<PlatformLinkService["begin"]>[0];
const MEMBER_UID = "lab-local";

export type YoutubeLabApi = {
  state(): Promise<Record<string, unknown>>;
  /** 발송 권한(youtube.force-ssl) 추가 동의 화면 주소 — 기존 연결의 다시 인증 흐름을 그대로 쓴다 */
  consent(): Promise<{ authUrl: string }>;
  setMode(mode: unknown): void;
  send(text: string): Promise<Awaited<ReturnType<YoutubeBot["sendDirect"]>>>;
  setCommands(items: unknown, respondToOwner?: boolean): void;
  setTimers(items: unknown): void;
  setAutoReply(enabled: boolean): void;
  startTimers(): void;
  stopTimers(): void;
};

export type ConnectMode = "link" | "reauth" | "change";
export type PlatformCard = {
  platform: Platform;
  label: string;
  /** 연결 방식: ACCOUNT(FLEXTV 본체 이벤트 수신) · OAUTH · WIDGET_URL */
  auth: string;
  /** REAL = 실제 연동 가능(설정되면) · BLOCKED = 확인되지 않아 열지 않음 */
  mode: "REAL" | "BLOCKED";
  availability: { state: "ACTIVE" | "NOT_CONFIGURED" | "BLOCKED"; reason: string | null };
  events: string[];
  plannedEvents: string[];
  /** 미확인 부분(화면에 그대로 표시) */
  unverified: string[];
  prerequisites: string[];
  /** 계정 연결(없으면 null). 계정 id 는 마스킹 */
  link: { connection: ConnectionView["connection"]; account: { title: string; handle: string }; collect: ConnectionView["collect"]; waiting?: boolean } | null;
  flextv?: ReturnType<FlextvReceiver["state"]>;
  counts: { real: number; mock: number };
};

const LABEL: Record<Platform, string> = { FLEXTV: "FLEXTV", YOUTUBE: "YouTube", CHZZK: "치지직", SOOP: "SOOP", TOONATION: "투네이션" };

export type Lab = {
  config: LabConfig;
  feed: Feed;
  hub: DebugHub;
  flextv: FlextvReceiver;
  state(): Promise<{ platforms: PlatformCard[]; redirectBase: string; mock: { auto: boolean; platforms: Platform[] } }>;
  /** 투네이션: 위젯 주소 연결 · 교체(다시 인증 · 계정 변경). 주소는 봉해 저장하고 어디에도 되돌려 주지 않는다 */
  connectToonation(widgetUrl: string): Promise<{ outcome: "LINKED" | "RELINKED" | "CHANGED" }>;
  connect(platform: Platform, mode: ConnectMode): Promise<{ authUrl: string }>;
  /** YouTube 채팅 발송 · 채팅 매니저(명령어 응답 · 타이머) 검증 기능 */
  youtube: YoutubeLabApi;
  complete(platform: Platform, input: { code: string | null; state: string | null; denied: boolean }): Promise<{ ok: boolean; outcome?: string }>;
  disconnect(platform: Platform): Promise<void>;
  setCollecting(platform: Platform, enabled: boolean): Promise<void>;
  emitMock(platform: Platform, kind: MockKind, opts: { text?: string; amount?: number; name?: string }): ChatLine;
  setMockAuto(enabled: boolean, platforms?: Platform[]): void;
  onStateChange(fn: () => void): () => void;
  close(): Promise<void>;
};

const timeoutHttp: HttpFn = (url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(15_000) });

export function createLab(config: LabConfig, overrides: { http?: HttpFn; connect?: EioConnector; toonation?: ToonConnector; timing?: Parameters<typeof collectorManager>[0]["timing"] } = {}): Lab {
  const hub = createDebugHub();
  const feed = createFeed();
  const stateListeners = new Set<() => void>();
  const changed = (): void => stateListeners.forEach((fn) => fn());

  const store = fileConnectionStore(join(config.dataDir, "connections.json"), (e) => {
    hub.log("state", e.platform, e.detail);
    changed();
  });
  const box = credentialBox(config.credKey);
  const http = teeHttp(overrides.http ?? timeoutHttp, hub);
  /** 투네이션 단계별 진단(payload 추출 · 소켓 연결). 값은 건수 · 상태 · 호스트만 — 주소 · payload 는 싣지 않는다 */
  const toonTrace: Trace = (step, summary, detail) => hub.event({ platform: "TOONATION", channel: step === "socket" || step === "socket-host" || step === "heartbeat" ? "socket" : "http", name: `진단 · ${step}`, summary, ...(detail ? { payload: detail } : {}) });
  const connect = teeConnect(overrides.connect ?? webSocketConnector, hub);
  /** YouTube API 호출량 · 예상 할당량(수집기의 quota 계수기를 대신한다 — 같은 예산 · 같은 take 규칙, 파일에 이어서 기록) */
  const usage = createUsageTracker(join(config.dataDir, "youtube-usage.json"), config.youtubeQuotaBudget);
  let sendScopeRequested = false;

  const providers: Partial<Record<LinkablePlatform, OAuthProvider>> = {
    ...(config.toonation ? { TOONATION: toonationProvider as unknown as OAuthProvider } : {}),
    ...(config.youtube
      ? {
          YOUTUBE: ((base: OAuthProvider): OAuthProvider => ({
            ...base,
            // 발송 권한 추가 동의 때만 scope 를 바꾼다(증분 동의: 이미 준 권한은 include_granted_scopes 로 이어짐). 평소 연결은 readonly 그대로
            authUrl: (state, redirectUri) => {
              const url = new URL(base.authUrl(state, redirectUri));
              if (sendScopeRequested) {
                url.searchParams.set("scope", YOUTUBE_SEND_SCOPE);
                url.searchParams.set("include_granted_scopes", "true");
              }
              return url.toString();
            }
          }))(googleProvider(config.youtube, http))
        }
      : {}),
    ...(config.chzzk ? { CHZZK: chzzkProvider(config.chzzk, http) } : {})
  };

  let youtubeWaiting = false;
  let manager: CollectorManager | null = null;

  // ---- YouTube 채팅 발송 · 채팅 매니저 검증 ----
  let liveChatId: string | null = null;
  let ownChannelId: string | null = null;
  const refreshOwn = async (): Promise<void> => {
    ownChannelId = (await store.get(MEMBER_UID, "YOUTUBE" as LinkablePlatform))?.channelId ?? null;
  };
  const youtubeTokens = () => {
    const provider = providers.YOUTUBE;
    if (!provider) throw new HttpError(503, "NOT_CONFIGURED", "이 PC 의 .env 에 YouTube 앱 정보가 없어요.");
    return tokenSource({ memberUid: MEMBER_UID, platform: "YOUTUBE" as LinkablePlatform }, { store, box, provider, now: Date.now, logger: hub.logger });
  };
  const sender = createYoutubeSender({ tokens: youtubeTokens, http, quota: usage.quota, liveChatId: () => liveChatId, hasConnection: async () => Boolean(providers.YOUTUBE) && Boolean(await store.get(MEMBER_UID, "YOUTUBE" as LinkablePlatform)) });
  const bot = createYoutubeBot({
    send: async (text) => {
      const r = await sender.send(text);
      hub.log(r.ok ? "info" : "error", "YOUTUBE", r.ok ? `채팅 발송 성공(${r.status}, ${r.units} units)` : `채팅 발송 실패: ${r.code} · ${r.reason}${r.status ? ` (HTTP ${r.status})` : ""}${r.message ? ` — ${r.message}` : ""}`);
      return r;
    },
    ownChannelId: () => ownChannelId,
    file: join(config.dataDir, "youtube-bot.json"),
    onChange: () => changed(),
    log: (m) => hub.log("info", "YOUTUBE", m)
  });
  const youtubeOnLine = async (line: ChatLine): Promise<void> => {
    await refreshOwn();
    bot.onLine(line);
  };
  const link = platformLinkService({
    store,
    box,
    providers,
    redirectBase: config.redirectBase,
    manager: { stopLocal: async (uid, platform) => void (await manager?.stopLocal(uid, platform)), sync: async () => void (await manager?.sync()) },
    logger: hub.logger
  });
  manager = collectorManager({
    store,
    box,
    providers,
    leases: memoryLeaseStore(),
    quota: usage.quota,
    http,
    connect,
    ingest: async (_uid, _mid, line) => {
      if (line.platform === "YOUTUBE") void youtubeOnLine(line);
      const test = isToonationTestLine(line);
      const added = feed.add(line, "REAL", { test });
      hub.event({ platform: line.platform, channel: "sink", name: line.kind === "DONATION" ? "donation" : line.kind === "SUBSCRIPTION" ? "subscription" : "line", summary: `${added ? "추가" : "중복"} · REAL${test ? " · 테스트 후원" : ""}`, payload: line });
    },
    logger: hub.logger,
    youtubeMinPollMs: config.youtubeMinPollMs,
    collectors: { ...(config.toonation ? { TOONATION: toonationCollector(overrides.toonation ?? wsConnector, { trace: toonTrace, onMessage: (m) => hub.event({ platform: "TOONATION", channel: "socket", name: "message", summary: m.summary, payload: m.payload }) }) } : {}), YOUTUBE: youtubeLabCollector((w) => { if (youtubeWaiting !== w) { youtubeWaiting = w; changed(); } }, (id) => { if (liveChatId !== id) { liveChatId = id; changed(); } }), CHZZK: chzzkLabCollector({ donation: config.chzzkDonation }) },
    ...(overrides.timing ? { timing: overrides.timing } : {})
  });
  manager.start();

  const flextv = createFlextvReceiver({ config: config.flextv, feed, hub, stateFile: join(config.dataDir, "lab-state.json") });
  feed.subscribe(() => changed());

  let autoTimer: ReturnType<typeof setInterval> | null = null;
  let autoPlatforms: Platform[] = [...PLATFORMS];

  const requireLinkable = (platform: Platform): LinkablePlatform => {
    if (platform === "TOONATION" && config.toonation) return platform as unknown as LinkablePlatform;
    if (isBlockedPlatform(platform)) throw new HttpError(409, "BLOCKED", `${LABEL[platform]} 실제 연동은 확인되지 않은 규격이 있어 열지 않았어요. (${BLOCKED_SLOTS[platform].reason})`);
    if (!(LINKABLE_PLATFORMS as readonly string[]).includes(platform)) throw new HttpError(400, "BAD_PLATFORM", "OAuth 로 연결하는 플랫폼이 아니에요(FLEXTV 는 본체 이벤트 수신).");
    return platform as LinkablePlatform;
  };

  const cardOf = async (platform: Platform): Promise<PlatformCard> => {
    const spec = PLATFORM_SPECS[platform];
    const counts = feed.count()[platform];
    const base = { platform, label: LABEL[platform], auth: spec.auth, events: [...spec.events], plannedEvents: [...spec.planned], prerequisites: [...spec.prerequisites], counts, link: null as PlatformCard["link"] };
    if (platform === "FLEXTV") {
      const s = flextv.state();
      return { ...base, mode: "REAL", events: ["CHAT", "DONATION"], plannedEvents: [], availability: s.configured ? { state: "ACTIVE", reason: null } : { state: "NOT_CONFIGURED", reason: ".env 에 FLEXTV_MEMBER_UID 가 없어요." }, unverified: ["후원(notice type 1)의 닉네임 · 단위 필드는 추정 매핑(원본 신규 도우미는 채팅만 통합 채팅으로 보냄)", "실제 이벤트는 FLEXTV 본체가 이 PC 로 보내야 도착함(본체 설정은 건드리지 않음)"], flextv: s };
    }
    if (isBlockedPlatform(platform) && !(platform === "TOONATION" && config.toonation)) return { ...base, mode: "BLOCKED", availability: { state: "BLOCKED", reason: BLOCKED_SLOTS[platform].reason }, unverified: ["공식 규격 미확인 — 어댑터 없음(모의 줄만 표시 가능)"] };
    const configured = Boolean(providers[platform as LinkablePlatform]);
    const row = await store.get(MEMBER_UID, platform as LinkablePlatform);
    const view = row ? viewOf(row) : null;
    const unverified =
      platform === "TOONATION"
        ? ["비공식 위젯 프로토콜(공식 연동 문서 · 서면 허용 미확인). 브라우저에서 확인됨: wss://ws.toon.at/ 연결(101), 초기 설정 메시지(type 0), 테스트 후원(code 101)", "payload(연결 정보) 획득 방식은 아직 공식 위젯 구조로 확인되지 않음 — 디버그의 '진단' 항목 참고", "heartbeat(#ping/#pong 텍스트 메시지)의 방향 · 주기는 미확인", "후원 금액은 투네이션 캐시 단위(원화 환산 여부 미확인), 이벤트 고유 id 미확인(uid 는 중복 키로 쓰지 않음)"]
      : platform === "CHZZK"
        ? ["실제 CHAT 소켓 리스너 이름 · payload 형식(객체/문자열)은 실방송 확인 필요(원본 문서 B-5)", ...(config.chzzkDonation ? ["후원 구독 경로 · DONATION payload 필드는 미확인(CHZZK_DONATION=on)"] : ["후원은 CHZZK_DONATION=on 일 때만(미확인 규격)"])]
        : ["슈퍼챗 · 멤버십은 받지 않음(FLEXTV 본체 경유 후원과 겹침 확인 전)", "하루 할당량 10,000 units 를 프로젝트가 공유"];
    return {
      ...base,
      mode: "REAL",
      events: platform === "TOONATION" ? ["DONATION"] : platform === "CHZZK" && config.chzzkDonation ? ["CHAT", "DONATION"] : [...spec.events],
      availability: platform === "TOONATION" ? { state: "ACTIVE", reason: null } : configured ? { state: "ACTIVE", reason: null } : { state: "NOT_CONFIGURED", reason: platform === "YOUTUBE" ? ".env 에 YOUTUBE_OAUTH_CLIENT_ID / _SECRET 이 없어요." : ".env 에 CHZZK_CLIENT_ID / _SECRET 이 없어요." },
      unverified,
      link: view ? { connection: view.connection, account: { title: view.account.title, handle: maskId(view.account.handle) }, collect: view.collect, ...(platform === "YOUTUBE" && view.collect.state === "RUNNING" ? { waiting: youtubeWaiting } : {}) } : null
    };
  };

  const lab: Lab = {
    config,
    feed,
    hub,
    flextv,
    async state() {
      return { platforms: await Promise.all(PLATFORMS.map(cardOf)), redirectBase: config.redirectBase, mock: { auto: autoTimer !== null, platforms: autoPlatforms } };
    },
    async connect(platform, mode) {
      const p = requireLinkable(platform);
      if (!providers[p]) throw new HttpError(503, "NOT_CONFIGURED", "이 PC 의 .env 에 앱 정보(Client ID/Secret)가 없어요.");
      const existing = await store.get(MEMBER_UID, p);
      if (mode !== "link" && !existing) throw new HttpError(404, "NOT_FOUND", "연결된 계정이 없어요. 먼저 연결하세요.");
      let { authUrl } = link.begin(LAB_MEMBER, p);
      // 계정 변경: 구글은 계정 선택 화면을 강제(치지직은 네이버 로그인 상태를 따라가므로 브라우저에서 네이버 계정을 바꾼 뒤 진행)
      if (mode === "change" && p === "YOUTUBE") {
        const url = new URL(authUrl);
        url.searchParams.set("prompt", "select_account consent");
        authUrl = url.toString();
      }
      hub.log("info", p, `${mode === "link" ? "연결" : mode === "reauth" ? "다시 인증" : "계정 변경"} 시작`);
      return { authUrl };
    },
    youtube: {
      async state() {
        await refreshOwn();
        const scope = await sender.scopeStatus();
        const row = await store.get(MEMBER_UID, "YOUTUBE" as LinkablePlatform);
        const view = row ? viewOf(row) : null;
        const minPollMs = config.youtubeMinPollMs;
        return {
          configured: Boolean(providers.YOUTUBE),
          connection: view ? { connection: view.connection, collect: view.collect.state, account: view.account.title, channel: maskId(view.account.handle) } : null,
          scope: { ...scope, required: "youtube.force-ssl" },
          liveChatDetected: liveChatId !== null,
          waitingBroadcast: youtubeWaiting,
          usage: usage.snapshot(),
          estimate: { minPollMs, pollUnitsPerHour: Math.round((3_600_000 / minPollMs) * 5), insertUnits: COST.CHAT_INSERT },
          bot: bot.state()
        };
      },
      async consent() {
        if (!providers.YOUTUBE) throw new HttpError(503, "NOT_CONFIGURED", "이 PC 의 .env 에 YouTube 앱 정보가 없어요.");
        sendScopeRequested = true;
        try {
          const r = await lab.connect("YOUTUBE", "reauth");
          hub.log("info", "YOUTUBE", "발송 권한(youtube.force-ssl) 추가 동의 시작");
          return r;
        } finally {
          sendScopeRequested = false;
        }
      },
      setMode: (m) => bot.setMode(m),
      send: (text) => bot.sendDirect(text),
      setCommands: (items, respondToOwner) => bot.setCommands(items, typeof respondToOwner === "boolean" ? { respondToOwner } : {}),
      setTimers: (items) => bot.setTimers(items),
      setAutoReply: (enabled) => bot.setAutoReply(enabled),
      startTimers: () => bot.startTimers(),
      stopTimers: () => bot.stopTimers()
    },
    async connectToonation(widgetUrl) {
      if (!config.toonation) throw new HttpError(409, "BLOCKED", "투네이션 실제 연동은 .env 의 TOONATION_ENABLED=on 으로 직접 켠 경우에만 쓸 수 있어요.");
      const url = widgetUrl.trim();
      if (!isWidgetUrl(url)) throw new HttpError(400, "BAD_WIDGET_URL", "투네이션 알림 위젯 주소(https://toon.at/widget/…) 형식이 아니에요.");
      // 연결 전에 한 번 확인: 위젯 페이지에서 연결 정보를 읽을 수 있는가(오류 문구에 주소는 싣지 않음)
      try {
        await fetchPayload(http, url, AbortSignal.timeout(20_000), toonTrace);
      } catch (error) {
        hub.log("error", "TOONATION", `위젯 확인 실패: ${error instanceof Error ? error.message : "원인 불명"}`);
        throw new HttpError(422, "WIDGET_CHECK_FAILED", error instanceof Error ? error.message : "위젯 주소를 확인하지 못했어요.");
      }
      const fingerprint = widgetFingerprint(url);
      const before = await store.get(MEMBER_UID, "TOONATION" as LinkablePlatform);
      await manager?.stopLocal(MEMBER_UID, "TOONATION" as LinkablePlatform);
      const credentials = { accessToken: url, refreshToken: url, expiresAt: WIDGET_NEVER_EXPIRES, scope: "widget" };
      if (before) await store.remove(MEMBER_UID, "TOONATION" as LinkablePlatform);
      await store.insert({ memberUid: MEMBER_UID, memberMid: MEMBER_UID, platform: "TOONATION" as LinkablePlatform, channelId: fingerprint, channelTitle: "투네이션 알림 위젯", secretEnc: box.seal(JSON.stringify(credentials)), status: "CONNECTING", collectEnabled: before?.collectEnabled ?? true, lastError: null });
      void manager?.sync().catch(() => undefined);
      const outcome = !before ? "LINKED" : before.channelId === fingerprint ? "RELINKED" : "CHANGED";
      hub.log("state", "TOONATION", `위젯 ${outcome === "LINKED" ? "연결" : outcome === "RELINKED" ? "다시 인증" : "교체"} 완료(지문 ${fingerprint})`);
      changed();
      return { outcome };
    },
    async complete(platform, input) {
      const p = requireLinkable(platform);
      const result = await link.complete(p, input);
      hub.log(result.ok ? "state" : "error", p, result.ok ? `계정 ${result.outcome === "CHANGED" ? "변경" : result.outcome === "RELINKED" ? "다시 인증" : "연결"} 완료` : "계정 연결 실패(동의 거절 · state 만료 · 토큰 교환 실패)");
      changed();
      return result.ok ? { ok: true, ...(result.outcome ? { outcome: result.outcome } : {}) } : { ok: false };
    },
    async disconnect(platform) {
      await link.disconnect(LAB_MEMBER, requireLinkable(platform));
      hub.log("state", platform, "연동 해제(토큰 폐기 요청 · 저장 정보 삭제)");
      changed();
    },
    async setCollecting(platform, enabled) {
      if (platform === "FLEXTV") {
        flextv.setEnabled(enabled);
        changed();
        return;
      }
      await link.setCollecting(LAB_MEMBER, requireLinkable(platform), enabled);
      changed();
    },
    emitMock(platform, kind, opts) {
      if (platform === "FLEXTV") {
        // FLEXTV 는 실제 수신 경로(receiver)를 그대로 태워 검증하되 MOCK 으로 표시
        const cfg = config.flextv;
        const body =
          kind === "DONATION"
            ? { type: "notice", id: cfg?.memberUid ?? "1", bjid: cfg?.bjid ?? "lab", data: { type: "1", msg: String(opts.amount ?? 100), nick: opts.name ?? "모의후원자", mid: "mock" } }
            : { type: "chat", id: cfg?.memberUid ?? "1", bjid: cfg?.bjid ?? "lab", data: { type: "chat", mid: "mock", nick: opts.name ?? "모의시청자", msg: opts.text ?? "모의 채팅", level: "n", platform: "flex" } };
        const r = flextv.handle(body, { source: "MOCK", token: null });
        const last = feed.list().at(-1);
        if (r.body.resultMap.returnVal !== 1 || !last) throw new HttpError(409, "REFUSED", r.body.message);
        return last.line;
      }
      const line = mockLine(platform, kind, opts);
      feed.add(line, "MOCK");
      hub.event({ platform, channel: "mock", name: kind.toLowerCase(), summary: "모의 줄(실제 수신 아님)", payload: line });
      return line;
    },
    setMockAuto(enabled, platforms) {
      if (platforms?.length) autoPlatforms = platforms.filter(isPlatform);
      if (autoTimer) clearInterval(autoTimer);
      autoTimer = null;
      if (enabled) {
        autoTimer = setInterval(() => {
          const line = randomMock(autoPlatforms.length ? autoPlatforms : PLATFORMS);
          if (line.platform === "FLEXTV") this.emitMock("FLEXTV", line.kind === "DONATION" ? "DONATION" : "CHAT", { text: line.text, ...(line.donation ? { amount: line.donation.value } : {}) });
          else {
            feed.add(line, "MOCK");
            hub.event({ platform: line.platform, channel: "mock", name: (line.kind ?? "CHAT").toLowerCase(), summary: "모의 줄(자동)", payload: line });
          }
        }, 1500);
      }
      changed();
    },
    onStateChange(fn) {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    async close() {
      if (autoTimer) clearInterval(autoTimer);
      bot.close();
      usage.flush();
      await manager?.stop();
    }
  };
  return lab;
}
