import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer as createNetServer } from "node:net";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { createLab } from "../src/lab/app.ts";
import { createLabServer } from "../src/lab/server.ts";
import { chzzkLineFromDonation, chzzkLabCollector, isDonationEvent } from "../src/lab/chzzkLab.ts";

const dir = mkdtempSync(join(tmpdir(), "lab-test-"));
const config = (extra = {}) => ({ host: "127.0.0.1", port: 0, redirectBase: "http://localhost:4999", credKey: "k".repeat(40), youtube: null, chzzk: null, youtubeQuotaBudget: 100, youtubeMinPollMs: 10, chzzkDonation: false, flextv: { memberUid: "1001", bjid: "bj", eventToken: null }, dataDir: dir, ...extra });

async function boot(cfg = config(), overrides = {}) {
  const probe = createNetServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const lab = createLab({ ...cfg, port }, overrides);
  const srv = createLabServer(lab);
  await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  const call = (method, path, body, headers = { "X-Lab": "1" }) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { lab, call, port, close: async () => { await lab.close(); srv.closeAllConnections?.(); srv.close(); } };
}
const closers = [];
after(async () => { for (const c of closers) await c(); });

test("SOOP · 투네이션 실제 연결 요청은 409 로 거절, 그 밖에 어댑터 없음", async () => {
  const t = await boot(); closers.push(t.close);
  for (const p of ["SOOP", "TOONATION"]) {
    const res = await t.call("POST", `/api/platforms/${p}/connect`, { mode: "link" });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.code, "BLOCKED");
  }
  const state = await (await t.call("GET", "/api/state")).json();
  const soop = state.platforms.find((p) => p.platform === "SOOP");
  assert.equal(soop.mode, "BLOCKED"); assert.equal(soop.availability.state, "BLOCKED"); assert.deepEqual(soop.events, []);
});

test("앱 정보가 없으면 YouTube · 치지직 연결은 503", async () => {
  const t = await boot(); closers.push(t.close);
  assert.equal((await t.call("POST", "/api/platforms/YOUTUBE/connect", { mode: "link" })).status, 503);
  assert.equal((await t.call("POST", "/api/platforms/CHZZK/connect", { mode: "reauth" })).status, 503);
});

test("모의 줄은 MOCK 으로 구분되고 같은 id 는 한 번만, 비우기는 모의만 지운다", async () => {
  const t = await boot(); closers.push(t.close);
  for (const platform of ["YOUTUBE", "CHZZK", "SOOP", "TOONATION", "FLEXTV"]) assert.equal((await t.call("POST", "/api/mock/emit", { platform, kind: "DONATION", amount: 7 })).status, 200);
  const { entries } = await (await t.call("GET", "/api/feed")).json();
  assert.equal(entries.length, 5);
  assert.ok(entries.every((e) => e.source === "MOCK"));
  const units = Object.fromEntries(entries.map((e) => [e.line.platform, e.line.donation.unit]));
  assert.deepEqual(units, { YOUTUBE: "KRW", CHZZK: "CHZZK_CHEESE", SOOP: "SOOP_BALLOON", TOONATION: "KRW", FLEXTV: "FLEXTV" });
  assert.ok(entries.every((e) => e.line.id.includes("mock-")));
  assert.equal(t.lab.feed.add(entries[0].line, "MOCK"), false);
});

test("FLEXTV 수신기: 채팅 변환, 회원 격리, 중지, 토큰", async () => {
  const t = await boot(config({ flextv: { memberUid: "1001", bjid: "bj", eventToken: "tok" } })); closers.push(t.close);
  const chat = (id, msg = "안녕") => ({ type: "chat", id, bjid: "bj", data: { type: "chat", mid: "7", nick: "시청자", msg, level: "n", platform: "flex" } });
  const post = (body, headers = {}) => t.call("POST", "/event/message", body, headers);
  assert.equal((await (await post(chat("1001"))).json()).resultMap.returnVal, 0, "토큰 없이는 거절");
  assert.equal((await post(chat("1001"))).status, 401);
  const ok = await post(chat("1001"), { "x-lab-token": "tok" });
  assert.equal((await ok.json()).resultMap.returnVal, 1);
  assert.equal((await (await post(chat("2002"), { "x-lab-token": "tok" })).json()).resultMap.returnVal, 0, "다른 회원 거절");
  const don = await post({ type: "notice", id: "1001", bjid: "bj", data: { type: "1", msg: "500", nick: "큰손" } }, { "x-lab-token": "tok" });
  assert.equal((await don.json()).resultMap.returnVal, 1);
  assert.equal((await (await post({ type: "status", id: "1001", bjid: "bj", data: { a: 1 } }, { "x-lab-token": "tok" })).json()).resultMap.returnVal, 0, "받지 않는 이벤트");
  const entries = t.lab.feed.list();
  assert.deepEqual(entries.map((e) => [e.source, e.line.kind ?? "CHAT", e.line.platform]), [["REAL", "CHAT", "FLEXTV"], ["REAL", "DONATION", "FLEXTV"]]);
  assert.equal(entries[1].line.donation.value, 500);
  assert.equal((await t.call("PUT", "/api/platforms/FLEXTV/collection", { enabled: false })).status, 200);
  assert.equal((await (await post(chat("1001"), { "x-lab-token": "tok" })).json()).resultMap.returnVal, 0, "중지 중 거절");
});

test("상태 변경 API 는 X-Lab 헤더와 같은 출처가 필요하고, 다른 Host 는 거절", async () => {
  const t = await boot(); closers.push(t.close);
  const raw = (headers, path = "/api/mock/emit", method = "POST") => new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: t.port, path, method, headers: { "Content-Type": "application/json", ...headers } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject);
    req.end(method === "GET" ? undefined : JSON.stringify({ platform: "SOOP" }));
  });
  assert.equal(await raw({}), 403, "X-Lab 없음");
  assert.equal(await raw({ "X-Lab": "1", Origin: "http://evil.example" }), 403, "다른 출처");
  assert.equal(await raw({ "X-Lab": "1", Origin: `http://localhost:${t.port}` }), 200, "같은 출처");
  assert.equal(await raw({ Host: "evil.example" }, "/api/state", "GET"), 403, "다른 Host");
});

test("디버그 · 상태 응답에 비밀값이 없다", async () => {
  const t = await boot(config({ youtube: { clientId: "yt-id-SECRETID", clientSecret: "yt-SECRET-VALUE" }, chzzk: { clientId: "cz-id", clientSecret: "cz-SECRET-VALUE" } })); closers.push(t.close);
  const a = await t.call("POST", "/api/platforms/YOUTUBE/connect", { mode: "link" });
  const { authUrl } = await a.json();
  assert.match(authUrl, /accounts\.google\.com/);
  assert.ok(!authUrl.includes("SECRET-VALUE"), "authUrl 에 client secret 이 들어가면 안 됨");
  const all = JSON.stringify(await (await t.call("GET", "/api/state")).json()) + JSON.stringify(await (await t.call("GET", "/api/debug")).json());
  assert.ok(!all.includes("SECRET-VALUE") && !all.includes("SECRETID"));
  assert.equal((await t.call("POST", "/api/platforms/YOUTUBE/connect", { mode: "change" })).status, 404, "연결 없이 계정 변경은 404");
});

test("치지직 후원 이벤트 변환(미확인 규격: 느슨하게 읽고 없으면 줄을 만들지 않음)", () => {
  const line = chzzkLineFromDonation({ donatorChannelId: "abc", donatorNickname: "후원자", payAmount: "1000", donationText: "화이팅" }, 1700000000000);
  assert.equal(line.kind, "DONATION"); assert.deepEqual(line.donation, { value: 1000, unit: "CHZZK_CHEESE" }); assert.equal(line.text, "화이팅"); assert.match(line.id, /^CHZZK:donation:/);
  assert.equal(chzzkLineFromDonation({ donatorNickname: "x" }, 1), null);
  assert.equal(chzzkLineFromDonation({ payAmount: "0" }, 1), null);
  assert.equal(isDonationEvent("DONATION", {}), true);
  assert.equal(isDonationEvent("CHAT", { senderChannelId: "a", content: "hi" }), false);
});

test("치지직 수집: 가짜 서버로 연결 → 채팅 · 후원 구독 → 줄 수신 → 해제까지", async () => {
  const calls = [];
  let socket;
  const http = async (url, init) => {
    calls.push(`${init?.method ?? "GET"} ${url.replace(/\?.*/, "")}`);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.includes("/auth/v1/token/revoke")) return json({ code: 200 });
    if (url.includes("/auth/v1/token")) return json({ code: 200, content: { accessToken: "AT-1", refreshToken: "RT-1", expiresIn: 86400 } });
    if (url.includes("/open/v1/users/me")) return json({ code: 200, content: { channelId: "chan-123456789", channelName: "테스트채널" } });
    if (url.includes("/sessions/auth")) return json({ code: 200, content: { url: "https://ssio.fake:443?auth=SESSIONSECRET" } });
    if (url.includes("/subscribe/")) return json({ code: 200 });
    return json({}, 404);
  };
  const connect = (_url, handlers) => { socket = handlers; queueMicrotask(() => handlers.onEvent("SYSTEM", { type: "connected", data: { sessionKey: "SK-1" } })); return { close() {} }; };
  const t = await boot(config({ chzzk: { clientId: "cid", clientSecret: "csec" }, chzzkDonation: true }), { http, connect }); closers.push(t.close);
  const { authUrl } = await (await t.call("POST", "/api/platforms/CHZZK/connect", { mode: "link" })).json();
  const state = new URL(authUrl).searchParams.get("state");
  const cb = await fetch(`http://127.0.0.1:${t.port}/api/v1/unified-chat/oauth/CHZZK/callback?code=CODE1&state=${encodeURIComponent(state)}`, { redirect: "manual" });
  assert.equal(cb.status, 302); assert.match(cb.headers.get("location"), /link=ok&platform=CHZZK&outcome=LINKED/);
  for (let i = 0; i < 50 && !calls.some((c) => c.includes("subscribe/chat")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(calls.some((c) => c.includes("subscribe/chat")));
  for (let i = 0; i < 50 && !calls.some((c) => c.includes("subscribe/donation")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(calls.some((c) => c.includes("subscribe/donation")), "후원 구독 요청");
  socket.onEvent("SYSTEM", { type: "subscribed", data: { eventType: "CHAT" } });
  socket.onEvent("CHAT", JSON.stringify({ senderChannelId: "sender-abcdef", content: "안녕하세요", profile: { nickname: "시청자1" }, userRoleCode: "common_user", messageTime: Date.now() }));
  socket.onEvent("DONATION", { donatorChannelId: "donor-abcdef", donatorNickname: "후원자1", payAmount: "2000", donationText: "감사해요" });
  for (let i = 0; i < 50 && t.lab.feed.list().length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  const lines = t.lab.feed.list();
  assert.deepEqual(lines.map((e) => [e.source, e.line.platform, e.line.kind ?? "CHAT"]), [["REAL", "CHZZK", "CHAT"], ["REAL", "CHZZK", "DONATION"]]);
  const view = (await (await t.call("GET", "/api/state")).json()).platforms.find((p) => p.platform === "CHZZK");
  assert.equal(view.link.connection, "LINKED"); assert.equal(view.link.collect.state, "RUNNING"); assert.equal(view.link.account.handle, "chan…89");
  // 디버그: 소켓 원문은 있되 세션 키 · 토큰은 가려짐
  const dbg = JSON.stringify(await (await t.call("GET", "/api/debug")).json());
  assert.ok(dbg.includes("안녕하세요")); assert.ok(!dbg.includes("SK-1") && !dbg.includes("SESSIONSECRET") && !dbg.includes("AT-1") && !dbg.includes("RT-1"));
  // 저장 파일에는 평문 토큰이 없다
  const saved = readFileSync(join(dir, "connections.json"), "utf8");
  assert.ok(!saved.includes("AT-1") && !saved.includes("RT-1") && saved.includes("v1."));
  // 수집 중지 → 시작, 해제
  assert.equal((await t.call("PUT", "/api/platforms/CHZZK/collection", { enabled: false })).status, 200);
  assert.equal((await (await t.call("GET", "/api/state")).json()).platforms.find((p) => p.platform === "CHZZK").link.collect.state, "OFF");
  assert.equal((await t.call("DELETE", "/api/platforms/CHZZK")).status, 200);
  assert.equal((await (await t.call("GET", "/api/state")).json()).platforms.find((p) => p.platform === "CHZZK").link, null);
  assert.ok(calls.some((c) => c.includes("token/revoke")), "해제 때 토큰 폐기 요청");
  assert.ok(JSON.parse(readFileSync(join(dir, "connections.json"), "utf8")).length === 0);
});

test("YouTube: liveBroadcasts 에서 mine 을 빼고, 방송 없음 · 라이브 불가 채널은 오류 아닌 방송 대기", async () => {
  const { fixLiveBroadcastsUrl } = await import("../src/lab/youtubeLab.ts");
  const fixed = fixLiveBroadcastsUrl("https://youtube.googleapis.com/youtube/v3/liveBroadcasts?part=snippet&broadcastStatus=active&mine=true&maxResults=1");
  assert.ok(!fixed.includes("mine") && fixed.includes("broadcastStatus=active"));
  assert.equal(fixLiveBroadcastsUrl("https://x/youtube/v3/channels?mine=true"), "https://x/youtube/v3/channels?mine=true");

  for (const scenario of ["empty", "notEnabled"]) {
    const urls = []; let attempts = 0;
    const http = async (url, init) => {
      const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
      if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "AT-YT", refresh_token: "RT-YT", expires_in: 3600, scope: "s" });
      if (url.includes("/channels?")) return json({ items: [{ id: "UC1234567890abcdef", snippet: { title: "내 채널" } }] });
      if (url.includes("/liveBroadcasts?")) {
        urls.push(url); attempts++;
        if (url.includes("mine=true")) return json({ error: { code: 400, message: "Incompatible parameters specified in the request: broadcastStatus, mine", errors: [{ reason: "incompatibleParameters" }] } }, 400);
        return scenario === "empty" ? json({ items: [] }) : json({ error: { code: 403, message: "not enabled", errors: [{ reason: "liveStreamingNotEnabled" }] } }, 403);
      }
      return json({}, 404);
    };
    const t = await boot(config({ youtube: { clientId: "id", clientSecret: "sec" }, dataDir: mkdtempSync(join(tmpdir(), "lab-yt-")) }), { http }); closers.push(t.close);
    const { authUrl } = await (await t.call("POST", "/api/platforms/YOUTUBE/connect", { mode: "link" })).json();
    const state = new URL(authUrl).searchParams.get("state");
    await fetch(`http://127.0.0.1:${t.port}/api/v1/unified-chat/oauth/YOUTUBE/callback?code=C&state=${encodeURIComponent(state)}`, { redirect: "manual" });
    for (let i = 0; i < 60 && attempts === 0; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(attempts, 1, `${scenario}: 재연결 반복 없이 한 번만 조회`);
    assert.ok(!urls[0].includes("mine"));
    const card = (await (await t.call("GET", "/api/state")).json()).platforms.find((p) => p.platform === "YOUTUBE");
    assert.equal(card.link.collect.state, "RUNNING"); assert.equal(card.link.collect.error, null); assert.equal(card.link.waiting, true);
    const logs = JSON.stringify(await (await t.call("GET", "/api/debug")).json());
    assert.ok(!logs.includes("AT-YT") && !logs.includes("RT-YT"));
    if (scenario === "notEnabled") assert.ok(logs.includes("liveStreamingNotEnabled"), "reason 이 로그에 남음");
  }
});

test("투네이션: 위젯 연결 → 후원 수신 → 비밀 비노출 → 끊김 재연결 → 해제", async () => {
  const { isWidgetUrl } = await import("../src/lab/toonation.ts");
  const WIDGET = "https://toon.at/widget/alertbox/AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHH";
  assert.ok(isWidgetUrl(WIDGET)); assert.ok(!isWidgetUrl("https://evil.example/widget/alertbox/AAAABBBBCCCC")); assert.ok(!isWidgetUrl("http://toon.at/widget/alertbox/AAAABBBBCCCC")); assert.ok(!isWidgetUrl("https://toon.at/dashboard"));
  const sockets = []; const pings = [];
  const toon = (url, h) => { const s = { h, url, closed: false }; sockets.push(s); queueMicrotask(() => h.onOpen()); return { ping: (d) => pings.push(d), close: () => { s.closed = true; } }; };
  let widgetStatus = 200;
  const http = async (url) => {
    if (url === WIDGET) return widgetStatus === 200 ? new Response('<script>var cfg={"payload":"PAYLOAD123abc","x":1}</script>', { status: 200 }) : new Response("", { status: widgetStatus });
    return new Response("{}", { status: 404 });
  };
  const t = await boot(config({ toonation: true, dataDir: mkdtempSync(join(tmpdir(), "lab-toon-")) }), { http, toonation: toon, timing: { backoffStartMs: 50, backoffMaxMs: 100, syncMs: 100000 } }); closers.push(t.close);
  assert.equal((await t.call("POST", "/api/toonation/widget", { url: "https://toon.at/dashboard" })).status, 400);
  const linked = await t.call("POST", "/api/toonation/widget", { url: WIDGET });
  assert.equal(linked.status, 200); assert.equal((await linked.json()).outcome, "LINKED");
  for (let i = 0; i < 60 && sockets.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(sockets[0].url, "wss://ws.toon.at/PAYLOAD123abc");
  sockets[0].h.onMessage(JSON.stringify({ code: 101, content: { account: "donor-account-1", name: "후원왕", amount: 3000, message: "화이팅" } }));
  sockets[0].h.onMessage(JSON.stringify({ code: 107, content: { name: "비트" } }));
  for (let i = 0; i < 40 && t.lab.feed.list().length < 1; i++) await new Promise((r) => setTimeout(r, 25));
  const lines = t.lab.feed.list();
  assert.equal(lines.length, 1); assert.equal(lines[0].source, "REAL");
  assert.deepEqual([lines[0].line.platform, lines[0].line.author.name, lines[0].line.donation, lines[0].line.text], ["TOONATION", "후원왕", { value: 3000, unit: "KRW" }, "화이팅"]);
  const card = () => t.call("GET", "/api/state").then((r) => r.json()).then((s) => s.platforms.find((p) => p.platform === "TOONATION"));
  assert.equal((await card()).link.collect.state, "RUNNING");
  // 비밀 비노출: 상태 · 디버그 · 저장 파일
  const everything = JSON.stringify(await card()) + JSON.stringify(await (await t.call("GET", "/api/debug")).json());
  for (const secret of ["AAAABBBBCCCC", "PAYLOAD123abc", "donor-account-1"]) assert.ok(!everything.includes(secret), `노출: ${secret} ${everything.slice(Math.max(0, everything.indexOf(secret) - 80), everything.indexOf(secret) + 60)}`);
  assert.ok(everything.includes("후원왕"), "원문 필드는 디버그에 있음");
  assert.ok(!readFileSync(join(t.lab.config.dataDir, "connections.json"), "utf8").includes("AAAABBBB"));
  // 끊김 → 자동 재연결
  sockets[0].h.onClose("socket closed(1006)");
  for (let i = 0; i < 80 && sockets.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(sockets.length, 2, "재연결");
  // 위젯 폐기(404) → 재인증 필요, 재연결 중단
  widgetStatus = 404; sockets[1].h.onClose("socket closed(1001)");
  for (let i = 0; i < 80 && (await card()).link.connection !== "REAUTH_REQUIRED"; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await card()).link.connection, "REAUTH_REQUIRED");
  // 같은 주소 다시 입력 = 다시 인증, 중지 · 해제
  widgetStatus = 200;
  assert.equal((await (await t.call("POST", "/api/toonation/widget", { url: WIDGET })).json()).outcome, "RELINKED");
  assert.equal((await t.call("PUT", "/api/platforms/TOONATION/collection", { enabled: false })).status, 200);
  assert.equal((await card()).link.collect.state, "OFF");
  assert.equal((await t.call("DELETE", "/api/platforms/TOONATION")).status, 200);
  assert.equal((await card()).link, null);
  assert.equal(JSON.parse(readFileSync(join(t.lab.config.dataDir, "connections.json"), "utf8")).length, 0);
});

test("투네이션은 TOONATION_ENABLED 없이는 막힌 채", async () => {
  const t = await boot(); closers.push(t.close);
  assert.equal((await t.call("POST", "/api/toonation/widget", { url: "https://toon.at/widget/alertbox/AAAABBBBCCCC" })).status, 409);
});
