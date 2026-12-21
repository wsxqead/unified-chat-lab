import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { createLab } from "../src/lab/app.ts";
import { createLabServer } from "../src/lab/server.ts";
import { createYoutubeBot } from "../src/lab/youtubeBot.ts";
import { classifySendError, createYoutubeSender, hasSendScope } from "../src/lab/youtubeSend.ts";
import { createUsageTracker } from "../src/lab/youtubeUsage.ts";

const closers = [];
after(async () => { for (const c of closers) await c(); });
const base = (extra = {}) => ({ host: "127.0.0.1", port: 0, redirectBase: "http://localhost:4999", credKey: "k".repeat(40), youtube: { clientId: "id", clientSecret: "sec" }, chzzk: null, youtubeQuotaBudget: 100000, youtubeMinPollMs: 10, chzzkDonation: false, toonation: false, flextv: null, dataDir: mkdtempSync(join(tmpdir(), "lab-ytbot-")), ...extra });
async function boot(cfg, overrides) {
  const probe = createNetServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const lab = createLab({ ...cfg, port }, overrides);
  const srv = createLabServer(lab);
  await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  const call = (method, path, body) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "Content-Type": "application/json", "X-Lab": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const close = async () => { await lab.close(); srv.closeAllConnections?.(); srv.close(); };
  closers.push(close);
  return { lab, call, port, cfg: { ...cfg, port } };
}
const wait = async (cond, ms = 4000) => { for (let i = 0; i < ms / 25 && !(await cond()); i++) await new Promise((r) => setTimeout(r, 25)); };
const OWN = "UCownchannel0000000000";

test("발송 scope 판별 · 오류 분류", () => {
  assert.equal(hasSendScope("https://www.googleapis.com/auth/youtube.readonly"), false);
  assert.equal(hasSendScope("https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl"), true);
  assert.equal(classifySendError(403, { error: { message: "m", errors: [{ reason: "insufficientPermissions" }] } }).code, "NO_SCOPE");
  assert.equal(classifySendError(403, { error: { errors: [{ reason: "liveChatEnded" }] } }).code, "CHAT_ENDED");
  assert.equal(classifySendError(403, { error: { errors: [{ reason: "rateLimitExceeded" }] } }).code, "RATE_LIMIT");
  assert.equal(classifySendError(403, { error: { errors: [{ reason: "quotaExceeded" }] } }).code, "QUOTA_API");
  assert.equal(classifySendError(401, {}).code, "AUTH");
  assert.equal(classifySendError(400, { error: { message: "bad", errors: [{ reason: "invalidMessage" }] } }).code, "API_ERROR");
});

test("사용량 기록: units · 호출 수 · 예산 초과 거절 · 재시작 이어쓰기", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "lab-usage-")), "u.json");
  let t = 1_700_000_000_000;
  const u = createUsageTracker(file, 60, () => t);
  assert.equal(await u.quota.take(5), true); assert.equal(await u.quota.take(20), true); assert.equal(await u.quota.take(20), true);
  assert.equal(await u.quota.take(20), false, "예산(60) 초과는 거절");
  const s = u.snapshot();
  assert.deepEqual([s.units, s.remaining, s.denied], [45, 15, 1]);
  assert.deepEqual(s.calls.map((c) => [c.label, c.count, c.subtotal]).sort(), [["liveChatMessages.insert", 2, 40], ["liveChatMessages.list", 1, 5]]);
  u.flush();
  assert.equal(createUsageTracker(file, 60, () => t).snapshot().units, 45, "재시작해도 이어짐");
  t += 2 * 86_400_000;
  assert.equal(u.snapshot().units, 0, "다음 날은 0");
});

const line = (over = {}) => ({ id: `YOUTUBE:${over.id ?? "m1"}`, platform: "YOUTUBE", externalMessageId: over.id ?? "m1", author: { id: over.author ?? "UCviewer", name: "시청자", roles: ["MEMBER"] }, text: over.text ?? "!안녕", at: over.at ?? 2_000, hidden: null });

test("봇: 기본은 꺼짐 · 명령어 응답 · 쿨다운 · 자기 메시지 반복 방지", async () => {
  let now = 1_000; const sent = []; let n = 0;
  const bot = createYoutubeBot({ now: () => now, ownChannelId: () => OWN, send: async (text) => { sent.push(text); return { ok: true, status: 200, id: `BOT${++n}`, units: 20 }; } });
  bot.setCommands([{ trigger: "!안녕", response: "안녕하세요!", cooldownSec: 30 }]);
  assert.equal(bot.state().autoReply.enabled, false, "기본 비활성");
  assert.throws(() => bot.setAutoReply(true), /공식 API/, "발송 방식을 고르기 전에는 못 켠다");
  bot.setMode("OFFICIAL_API");
  bot.onLine(line({ id: "a" })); await wait(() => false, 50);
  assert.equal(sent.length, 0, "자동 응답이 꺼져 있으면 응답하지 않는다");
  bot.setAutoReply(true); now = 5_000;
  bot.onLine(line({ id: "old", at: 500 })); assert.equal(sent.length, 0, "켜기 전 기록에는 응답하지 않는다");
  bot.onLine(line({ id: "b", at: 6_000 })); await wait(() => sent.length === 1);
  assert.deepEqual(sent, ["안녕하세요!"]);
  // 봇이 보낸 메시지가 수집돼 다시 들어와도(같은 id · 같은 글 + 본인 계정) 응답하지 않는다
  now = 50_000;
  bot.onLine(line({ id: "BOT1", author: OWN, text: "안녕하세요!", at: 49_000 }));
  bot.onLine(line({ id: "BOT-other-id", author: OWN, text: "안녕하세요!", at: 49_500 }));
  // 응답 글에 명령어가 들어 있어도 루프하지 않는다
  bot.setCommands([{ trigger: "!안녕", response: "!안녕 이라고 해 보세요", cooldownSec: 5 }]);
  now = 60_000; bot.onLine(line({ id: "c", at: 59_000 })); await wait(() => sent.length === 2);
  now = 70_000; bot.onLine(line({ id: "BOT2", author: OWN, text: "!안녕 이라고 해 보세요", at: 69_000 }));
  await wait(() => false, 100);
  assert.equal(sent.length, 2, "자기 메시지에 반복 응답하지 않음");
  // 쿨다운
  now = 61_000; bot.onLine(line({ id: "d", at: 60_900 })); await wait(() => false, 60);
  assert.equal(sent.length, 2, "쿨다운 안에는 응답하지 않음");
  // 방송자 본인 입력 응답 옵션
  bot.setCommands([{ trigger: "!안녕", response: "본인응답", cooldownSec: 5 }], { respondToOwner: false });
  now = 120_000; bot.onLine(line({ id: "own1", author: OWN, text: "!안녕", at: 119_000 })); await wait(() => false, 60);
  assert.equal(sent.length, 2, "방송자 본인 입력 무시 옵션");
  bot.setCommands([{ trigger: "!안녕", response: "본인응답", cooldownSec: 5 }], { respondToOwner: true });
  now = 130_000; bot.onLine(line({ id: "own2", author: OWN, text: "!안녕", at: 129_000 })); await wait(() => sent.length === 3);
  assert.equal(sent[2], "본인응답");
  bot.close();
});

test("봇: 타이머 주기 · 입력 검증 · 연속 실패 자동 중지 · 방식 끄면 중지", async () => {
  let now = 0; const sent = []; let fail = false;
  const bot = createYoutubeBot({ now: () => now, ownChannelId: () => OWN, send: async (text) => { sent.push(text); return fail ? { ok: false, status: 403, code: "NO_SCOPE", reason: "insufficientPermissions", message: "x", units: 0 } : { ok: true, status: 200, id: `T${sent.length}`, units: 50 }; } });
  assert.throws(() => bot.setTimers([{ text: "공지", intervalSec: 10 }]), /30초/);
  assert.throws(() => bot.setTimers([{ text: "", intervalSec: 60 }]), /1~200자/);
  assert.throws(() => bot.setTimers([{ text: "가".repeat(201), intervalSec: 60 }]), /1~200자/);
  bot.setTimers([{ text: "공지입니다", intervalSec: 60 }]);
  assert.equal(bot.state().timers.estimatedUnitsPerDay, 1440 * 20);
  assert.throws(() => bot.startTimers(), /공식 API/);
  bot.setMode("OFFICIAL_API"); bot.startTimers();
  now = 59_000; bot.tick(); await wait(() => false, 40); assert.equal(sent.length, 0, "첫 발송은 한 주기 뒤");
  now = 61_000; bot.tick(); await wait(() => sent.length === 1); assert.deepEqual(sent, ["공지입니다"]);
  now = 62_000; bot.tick(); await wait(() => false, 40); assert.equal(sent.length, 1, "주기 전에는 다시 보내지 않음");
  assert.equal(bot.state().timers.items[0].nextInSec, 59);
  fail = true;
  for (const t of [122_000, 183_000, 244_000]) { now = t; bot.tick(); await wait(() => bot.state().log.length >= (t === 122_000 ? 2 : t === 183_000 ? 3 : 4)); }
  assert.equal(bot.state().timers.running, false, "권한 부족이 3회 연속이면 스스로 멈춘다");
  assert.equal(bot.state().log[0].code, "NO_SCOPE");
  bot.startTimers(); bot.setMode("OFF"); assert.equal(bot.state().timers.running, false, "발송 방식을 끄면 타이머도 멈춘다");
  assert.throws(() => bot.setMode("UNOFFICIAL_SESSION"), /구현하지 않음/);
  bot.close();
});

test("봇: 속도 제한(rateLimitExceeded) 뒤 60초는 자동 발송을 쉰다", async () => {
  let now = 0; const sent = []; let limited = true;
  const bot = createYoutubeBot({ now: () => now, ownChannelId: () => OWN, send: async (text) => { sent.push(text); return limited ? { ok: false, status: 403, code: "RATE_LIMIT", reason: "rateLimitExceeded", message: "too many", units: 20 } : { ok: true, status: 200, id: "Z", units: 20 }; } });
  bot.setMode("OFFICIAL_API"); bot.setTimers([{ text: "공지", intervalSec: 30 }]); bot.startTimers();
  now = 31_000; bot.tick(); await wait(() => sent.length === 1);
  limited = false; now = 62_000; bot.tick(); await wait(() => bot.state().log.length >= 2);
  assert.equal(sent.length, 1, "쉬는 동안은 YouTube 에 보내지 않는다");
  assert.equal(bot.state().log[0].reason, "backoff"); assert.equal(bot.state().timers.running, true, "속도 제한은 자동 중지 사유가 아님");
  now = 95_000; bot.tick(); await wait(() => sent.length === 2); assert.equal(sent.length, 2);
  bot.close();
});

test("공식 API 발송: 권한 없음은 호출 없이 거절 → 추가 동의 → 채팅 수신 · 명령어 응답 · 자기 메시지 무시 · 사용량 · 비밀 비노출", async () => {
  let granted = "https://www.googleapis.com/auth/youtube.readonly";
  const calls = { insert: [], list: 0, broadcasts: 0 };
  const inbox = []; let insertSeq = 0; const authSeen = new Set();
  const j = (b, status = 200) => new Response(JSON.stringify(b), { status });
  const http = async (url, init) => {
    if (url.includes("oauth2.googleapis.com/token")) return j({ access_token: "AT-SECRET-YT", refresh_token: "RT-SECRET-YT", expires_in: 3600, scope: granted });
    if (url.includes("/channels?")) return j({ items: [{ id: OWN, snippet: { title: "내 채널" } }] });
    if (url.includes("/liveBroadcasts?")) { calls.broadcasts++; return j({ items: [{ snippet: { liveChatId: "CHAT-1" } }] }); }
    if (url.includes("/liveChat/messages?") && (init?.method ?? "GET") === "GET") {
      calls.list++;
      return j({ items: inbox.splice(0).map((m) => ({ id: m.id, snippet: { type: "textMessageEvent", textMessageDetails: { messageText: m.text }, publishedAt: new Date().toISOString() }, authorDetails: { channelId: m.author, displayName: m.author === OWN ? "내 채널" : "시청자", isChatOwner: m.author === OWN } })), nextPageToken: "NP", pollingIntervalMillis: 60 });
    }
    if (url.includes("/liveChat/messages?") && init?.method === "POST") {
      authSeen.add(init.headers.Authorization);
      const body = JSON.parse(init.body); calls.insert.push(body);
      return j({ id: `BOTMSG-${++insertSeq}`, snippet: { type: "textMessageEvent" } });
    }
    return j({}, 404);
  };
  const t = await boot(base(), { http });
  const link = async () => {
    const { authUrl } = await (await t.call("POST", "/api/platforms/YOUTUBE/connect", { mode: "link" })).json();
    const st = new URL(authUrl).searchParams.get("state");
    await fetch(`http://127.0.0.1:${t.port}/api/v1/unified-chat/oauth/YOUTUBE/callback?code=C&state=${encodeURIComponent(st)}`, { redirect: "manual" });
    return authUrl;
  };
  const normalUrl = new URL(await link());
  assert.ok(!normalUrl.searchParams.get("scope").includes("force-ssl"), "평소 연결은 readonly 만 요청(기존 동작 유지)");
  await wait(async () => (await (await t.call("GET", "/api/youtube/bot")).json()).liveChatDetected === true);
  let st = await (await t.call("GET", "/api/youtube/bot")).json();
  assert.equal(st.scope.canSend, false); assert.equal(st.liveChatDetected, true); assert.equal(st.bot.mode, "OFF");
  assert.equal((await t.call("POST", "/api/youtube/send", { text: "안녕" })).status, 409, "방식을 고르기 전엔 거절");
  assert.equal((await t.call("PUT", "/api/youtube/mode", { mode: "UNOFFICIAL_SESSION" })).status, 409);
  assert.equal((await t.call("PUT", "/api/youtube/mode", { mode: "OFFICIAL_API" })).status, 200);
  const denied = await t.call("POST", "/api/youtube/send", { text: "안녕" });
  assert.equal(denied.status, 422); assert.equal((await denied.json()).error.code, "NO_SCOPE");
  assert.equal(calls.insert.length, 0, "권한이 없으면 YouTube 에 요청하지 않는다");
  // 추가 동의: force-ssl 요청 + 증분 동의, 연결 정보는 그대로
  const consentUrl = new URL((await (await t.call("POST", "/api/youtube/consent")).json()).authUrl);
  assert.ok(consentUrl.searchParams.get("scope").includes("youtube.force-ssl")); assert.equal(consentUrl.searchParams.get("include_granted_scopes"), "true");
  granted = "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl";
  await fetch(`http://127.0.0.1:${t.port}/api/v1/unified-chat/oauth/YOUTUBE/callback?code=C2&state=${encodeURIComponent(consentUrl.searchParams.get("state"))}`, { redirect: "manual" });
  await wait(async () => (await (await t.call("GET", "/api/youtube/bot")).json()).scope.canSend === true);
  // 직접 발송
  assert.equal((await t.call("POST", "/api/youtube/send", { text: "x".repeat(201) })).status, 422);
  const ok = await t.call("POST", "/api/youtube/send", { text: "직접 보낸 글" });
  assert.equal(ok.status, 200); assert.deepEqual([calls.insert[0].snippet.liveChatId, calls.insert[0].snippet.textMessageDetails.messageText, calls.insert[0].snippet.type], ["CHAT-1", "직접 보낸 글", "textMessageEvent"]);
  // 명령어 자동 응답 (기본 꺼짐 → 명시적으로 켬)
  assert.equal((await t.call("PUT", "/api/youtube/commands", { items: [{ trigger: "!안녕", response: "안녕하세요 봇입니다", cooldownSec: 5 }] })).status, 200);
  assert.equal((await (await t.call("GET", "/api/youtube/bot")).json()).bot.autoReply.enabled, false);
  assert.equal((await t.call("PUT", "/api/youtube/auto-reply", { enabled: true })).status, 200);
  await new Promise((r) => setTimeout(r, 30));
  inbox.push({ id: "V1", text: "!안녕", author: "UCviewer" });
  await wait(() => calls.insert.length === 2);
  assert.equal(calls.insert[1].snippet.textMessageDetails.messageText, "안녕하세요 봇입니다");
  // 봇이 보낸 글이 채팅으로 되돌아와도(같은 id) 더 보내지 않는다 + 응답 글이 명령어를 포함해도
  inbox.push({ id: "BOTMSG-2", text: "안녕하세요 봇입니다", author: OWN });
  inbox.push({ id: "BOTMSG-1", text: "직접 보낸 글", author: OWN });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(calls.insert.length, 2, "자기 메시지에 반복 응답하지 않음");
  assert.equal(authSeen.size, 1);
  // 사용량: 폴링(5) + 방송조회(1) + 발송 2건(100)
  st = await (await t.call("GET", "/api/youtube/bot")).json();
  assert.equal(st.usage.calls.find((c) => c.label === "liveChatMessages.insert").count, 2);
  assert.ok(st.usage.units >= 2 * 20 + 1 * 5 + 1, `units=${st.usage.units}`);
  assert.equal(st.bot.log.filter((l) => l.ok).length, 2);
  // 비밀 비노출 + 저장 파일에 토큰 없음
  const everything = JSON.stringify(st) + JSON.stringify(await (await t.call("GET", "/api/debug")).json());
  for (const s of ["AT-SECRET-YT", "RT-SECRET-YT", "sec"]) assert.ok(!everything.includes(`"${s}"`) && !everything.includes("AT-SECRET") && !everything.includes("RT-SECRET"), s);
  assert.ok(!readFileSync(join(t.cfg.dataDir, "youtube-bot.json"), "utf8").includes("SECRET"));
  // 자동 응답 중지 · 타이머 시작/중지 API
  assert.equal((await t.call("PUT", "/api/youtube/timers", { items: [{ text: "공지", intervalSec: 10 }] })).status, 400);
  assert.equal((await t.call("PUT", "/api/youtube/timers", { items: [{ text: "공지", intervalSec: 60 }] })).status, 200);
  assert.equal((await t.call("POST", "/api/youtube/timers/start")).status, 200);
  assert.equal((await (await t.call("GET", "/api/youtube/bot")).json()).bot.timers.running, true);
  assert.equal((await t.call("POST", "/api/youtube/timers/stop")).status, 200);
  assert.equal((await t.call("PUT", "/api/youtube/auto-reply", { enabled: false })).status, 200);
});

test("발송기: API 오류가 분류돼 돌아오고 사용량에 잡힌다(권한 · 채팅 종료 · 할당량 예산)", async () => {
  const mk = (status, body, budget = 1000) => {
    const usage = createUsageTracker(null, budget);
    const sender = createYoutubeSender({ tokens: () => ({ credentials: async () => ({ accessToken: "AT", refreshToken: "RT", expiresAt: 9e15, scope: "https://www.googleapis.com/auth/youtube.force-ssl" }), accessToken: async () => "AT" }), http: async () => new Response(JSON.stringify(body), { status }), quota: usage.quota, liveChatId: () => "C", hasConnection: async () => true });
    return { sender, usage };
  };
  let r = await mk(403, { error: { message: "chat ended", errors: [{ reason: "liveChatEnded" }] } }).sender.send("hi");
  assert.deepEqual([r.ok, r.code, r.reason], [false, "CHAT_ENDED", "liveChatEnded"]);
  const m = mk(200, { id: "X" }, 30); r = await m.sender.send("hi"); assert.equal(r.ok, true);
  r = await m.sender.send("again"); assert.deepEqual([r.ok, r.code], [false, "QUOTA_BUDGET"]);
});
