// 화면은 textContent 로만 그린다(수신 글에 HTML 이 있어도 실행되지 않음).
const PLATFORMS = ["FLEXTV", "YOUTUBE", "CHZZK", "SOOP", "TOONATION"];
const LABEL = { FLEXTV: "FLEXTV", YOUTUBE: "YouTube", CHZZK: "치지직", SOOP: "SOOP", TOONATION: "투네이션" };
const COLLECT = { OFF: ["꺼짐", ""], STARTING: ["시작 중", "warn"], RUNNING: ["수집 중", "ok"], RETRYING: ["재연결 중", "warn"], QUOTA: ["할당량 소진", "warn"], ERROR: ["오류", "bad"], BLOCKED: ["재인증 필요", "bad"] };
const FEED_MAX = 300;

const $ = (id) => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") el.setAttribute("style", v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
const api = async (method, path, body) => {
  const res = await fetch(path, { method, headers: { "X-Lab": "1", "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `요청 실패(${res.status})`);
  return data;
};
const toast = (text, kind = "") => { const b = $("banner"); b.hidden = false; b.className = `banner ${kind}`; b.textContent = text; clearTimeout(toast.t); toast.t = setTimeout(refreshBanner, 6000); };
const time = (ms) => new Date(ms).toLocaleTimeString("ko-KR", { hour12: false });
const won = (n) => Number(n).toLocaleString("ko-KR");
const donationLabel = (d) => d.unit === "KRW" ? `후원 ${won(d.value)}원` : d.unit === "TOONATION_CASH" ? `후원 투네이션 캐시 ${won(d.value)}` : d.unit === "CHZZK_CHEESE" ? `후원 치즈 ${won(d.value)}개` : d.unit === "SOOP_BALLOON" ? `후원 별풍선 ${won(d.value)}개` : d.unit === "FLEXTV" ? `후원 ${won(d.value)} (FLEXTV 단위 미확인)` : `후원 ${won(d.value)} ${d.unit}`;

let state = { platforms: [], mock: { auto: false } };
let filters = JSON.parse(localStorage.getItem("lab.filters") ?? "null") ?? { platforms: PLATFORMS, kind: "ALL", source: "ALL" };
const entries = [];
let unreadErr = 0;

// ---------- 플랫폼 카드 ----------
const act = (fn, okText) => async () => { try { await fn(); if (okText) toast(okText); } catch (e) { toast(e.message, "fail"); } };
function card(p) {
  const real = p.mode === "REAL";
  const link = p.link;
  const col = link?.collect;
  const buttons = [];
  if (p.platform === "FLEXTV") {
    const on = p.flextv?.enabled;
    buttons.push(h("button", { class: on ? "" : "primary", disabled: !p.flextv?.configured, onclick: act(() => api("PUT", "/api/platforms/FLEXTV/collection", { enabled: !on })) }, on ? "수신 중지" : "수신 시작"));
  } else if (real && p.platform === "TOONATION") {
    const input = h("input", { type: "password", autocomplete: "off", placeholder: "https://toon.at/widget/… (본인 알림 위젯 주소)", style: "width:100%", "data-toon": "1" });
    buttons.push(input);
    buttons.push(h("button", { class: "primary", onclick: act(async () => { const r = await api("POST", "/api/toonation/widget", { url: input.value }); input.value = ""; toast(r.outcome === "LINKED" ? "투네이션 위젯 연결됨" : r.outcome === "RELINKED" ? "투네이션 위젯 다시 인증됨" : "투네이션 위젯 교체됨", "ok"); }) }, link ? "위젯 주소 교체(재인증 · 변경)" : "위젯 연결"));
    if (link) {
      buttons.push(h("button", { class: col.enabled ? "" : "primary", onclick: act(() => api("PUT", "/api/platforms/TOONATION/collection", { enabled: !col.enabled })) }, col.enabled ? "수집 중지" : "수집 시작"));
      buttons.push(h("button", { class: "danger", onclick: act(async () => { if (confirm("투네이션 연동을 해제할까요? 저장된 위젯 주소(암호화본)를 지웁니다.")) await api("DELETE", "/api/platforms/TOONATION"); }) }, "연동 해제"));
    }
  } else if (real) {
    const usable = p.availability.state === "ACTIVE";
    if (!link) buttons.push(h("button", { class: "primary", disabled: !usable, onclick: act(async () => { const r = await api("POST", `/api/platforms/${p.platform}/connect`, { mode: "link" }); location.href = r.authUrl; }) }, "연결하기"));
    else {
      const needs = link.connection === "REAUTH_REQUIRED";
      buttons.push(h("button", { class: needs ? "primary" : "", onclick: act(async () => { const r = await api("POST", `/api/platforms/${p.platform}/connect`, { mode: "reauth" }); location.href = r.authUrl; }) }, "다시 인증"));
      buttons.push(h("button", { onclick: act(async () => { const r = await api("POST", `/api/platforms/${p.platform}/connect`, { mode: "change" }); location.href = r.authUrl; }) }, "계정 변경"));
      buttons.push(h("button", { class: col.enabled ? "" : "primary", disabled: needs && !col.enabled, onclick: act(() => api("PUT", `/api/platforms/${p.platform}/collection`, { enabled: !col.enabled })) }, col.enabled ? "수집 중지" : "수집 시작"));
      buttons.push(h("button", { class: "danger", onclick: act(async () => { if (confirm(`${p.label} 연동을 해제할까요? 토큰 폐기를 요청하고 저장된 연결 정보를 지웁니다.`)) await api("DELETE", `/api/platforms/${p.platform}`); }) }, "연동 해제"));
    }
  } else buttons.push(h("button", { disabled: true }, "실제 연동 비활성"));

  const badges = [];
  if (p.platform === "FLEXTV") badges.push(h("span", { class: `badge ${p.flextv.enabled && p.flextv.configured ? "ok" : ""}` }, !p.flextv.configured ? "회원 미설정" : p.flextv.enabled ? "수신 대기" : "수신 꺼짐"));
  else if (link) {
    badges.push(h("span", { class: `badge ${link.connection === "LINKED" ? "ok" : "bad"}` }, link.connection === "LINKED" ? "연결됨" : "재인증 필요"));
    const [t, k] = COLLECT[col.state] ?? [col.state, ""];
    badges.push(h("span", { class: `badge ${k}` }, link.waiting ? "방송 대기(수집 중)" : `수집 ${t}`));
  } else badges.push(h("span", { class: "badge" }, real ? "연결 안 됨" : "비활성"));

  const mock = h("details", {}, h("summary", {}, "모의 이벤트 보내기 (실제 아님)"),
    h("div", { class: "mockbox" },
      h("button", { onclick: act(() => api("POST", "/api/mock/emit", { platform: p.platform, kind: "CHAT" })) }, "채팅"),
      h("input", { type: "number", min: 1, value: "1000", "data-amount": p.platform, title: "후원 금액(플랫폼 단위)" }),
      h("button", { onclick: act(() => api("POST", "/api/mock/emit", { platform: p.platform, kind: "DONATION", amount: Number(document.querySelector(`[data-amount=${p.platform}]`).value) || undefined })) }, "후원"),
      p.platform === "FLEXTV" ? null : h("button", { onclick: act(() => api("POST", "/api/mock/emit", { platform: p.platform, kind: "SUBSCRIPTION" })) }, "구독")));

  const extra = [];
  if (p.platform === "FLEXTV" && p.flextv) {
    const f = p.flextv;
    extra.push(h("div", { class: "kv" }, `수신 주소 `, h("b", {}, `POST ${location.origin}/event/message`)));
    extra.push(h("div", { class: "kv" }, `대상 회원 `, h("b", {}, f.memberUid ?? "-"), ` · 수신 ${f.received} · 거절 ${f.refused}`, f.lastEventAt ? ` · 마지막 ${time(f.lastEventAt)}` : ""));
    if (f.lastRefusal) extra.push(h("div", { class: "err" }, `마지막 거절: ${f.lastRefusal}`));
  }
  if (link) {
    extra.push(h("div", { class: "kv" }, `계정 `, h("b", {}, link.account.title), ` (${link.account.handle})`));
    if (col.error) extra.push(h("div", { class: "err" }, col.error));
  }
  if (p.availability.state !== "ACTIVE" && p.availability.reason) extra.push(h("div", { class: "note" }, p.availability.reason));
  if (p.platform === "CHZZK" && !link) extra.push(h("div", { class: "kv" }, "계정 변경은 네이버에서 계정을 바꾼 뒤 진행"));

  return h("div", { class: "card", style: `--c:var(--${p.platform})` },
    h("h3", {}, p.label, h("span", { class: `tag ${real ? "real" : "blocked"}` }, real ? "실제 연동" : "실제 연동 막음")),
    h("div", { class: "row" }, badges),
    h("div", { class: "kv" }, `받는 이벤트: `, h("b", {}, p.events.length ? p.events.join(" · ") : "없음"), p.plannedEvents.length ? ` (예정: ${p.plannedEvents.join(" · ")})` : ""),
    h("div", { class: "kv" }, `줄 수: 실제 ${p.counts.real} · 모의 ${p.counts.mock}`),
    extra,
    h("div", { class: "row" }, buttons),
    p.unverified.length ? h("details", {}, h("summary", {}, `미확인 · 제한 ${p.unverified.length}건`), h("ul", {}, p.unverified.map((u) => h("li", {}, u)))) : null,
    p.prerequisites.length && !real ? h("details", {}, h("summary", {}, "열기 전에 확인할 것"), h("ul", {}, p.prerequisites.map((u) => h("li", {}, u)))) : null,
    mock);
}
function renderCards() {
  const toonDraft = document.querySelector("[data-toon]")?.value ?? "";
  const open = new Set([...document.querySelectorAll(".card details[open]")].map((d) => d.closest(".card").querySelector("h3").firstChild.textContent + d.querySelector("summary").textContent));
  const amounts = Object.fromEntries([...document.querySelectorAll("[data-amount]")].map((i) => [i.dataset.amount, i.value]));
  $("cards").replaceChildren(...state.platforms.map(card));
  for (const c of document.querySelectorAll(".card")) for (const d of c.querySelectorAll("details")) if (open.has(c.querySelector("h3").firstChild.textContent + d.querySelector("summary").textContent)) d.open = true;
  for (const [k, v] of Object.entries(amounts)) { const i = document.querySelector(`[data-amount=${k}]`); if (i) i.value = v; }
  const toon = document.querySelector("[data-toon]"); if (toon && toonDraft) toon.value = toonDraft;
  $("autoMock").checked = state.mock.auto;
  refreshBanner();
}
function refreshBanner() {
  const b = $("banner");
  const mock = state.platforms.reduce((n, p) => n + p.counts.mock, 0);
  const real = state.platforms.reduce((n, p) => n + p.counts.real, 0);
  b.className = "banner";
  b.hidden = !(mock > 0 || state.mock.auto);
  b.textContent = `모의 줄 ${mock}개가 섞여 있어요${state.mock.auto ? " (자동 생성 중)" : ""} — 점선 + MOCK 표시는 실제 수신이 아닙니다. 실제 ${real}줄.`;
}

// ---------- 피드 ----------
function lineEl(e) {
  const l = e.line;
  const cls = ["line", l.kind === "DONATION" ? "donation" : l.kind === "SUBSCRIPTION" ? "subscription" : "", e.source === "MOCK" || e.test ? "mock" : ""].join(" ");
  const roles = (l.author.roles ?? []).map((r) => (r === "OWNER" ? "방송자" : r === "MODERATOR" ? "매니저" : ""));
  return h("div", { class: cls, style: `--c:var(--${l.platform})` },
    h("span", { class: "time" }, time(l.at)), h("span", { class: "pf" }, LABEL[l.platform]),
    e.source === "MOCK" ? h("span", { class: "mockmark" }, "MOCK") : null,
    e.test ? h("span", { class: "mockmark" }, "테스트 후원") : null,
    h("span", {}, h("span", { class: "name" }, l.author.name), " ", roles[0] ? h("span", { class: "role" }, roles[0]) : null, " ",
      l.kind === "DONATION" ? h("span", { class: "amount" }, donationLabel(l.donation)) : null,
      l.kind === "SUBSCRIPTION" ? h("span", { class: "amount" }, `구독 ${l.subscription?.months ?? "?"}개월`) : null,
      l.text ? h("span", {}, (l.kind ? " · " : " ") + l.text) : null));
}
const pass = (e) => filters.platforms.includes(e.line.platform) && (filters.kind === "ALL" || (e.line.kind ?? "CHAT") === filters.kind) && (filters.source === "ALL" || e.source === filters.source);
function renderFeed() {
  const shown = entries.filter(pass);
  $("feed").replaceChildren(...(shown.length ? shown.map(lineEl) : [h("div", { class: "empty" }, entries.length ? "필터에 맞는 줄이 없어요." : "아직 줄이 없어요. 플랫폼을 연결해 수집을 시작하거나 모의 이벤트를 보내 보세요.")]));
  $("feedCount").textContent = `표시 ${shown.length} / 보관 ${entries.length} (최대 ${FEED_MAX})`;
  scrollFeed();
}
const scrollFeed = () => { if ($("follow").checked) $("feed").scrollTop = $("feed").scrollHeight; };
function addEntry(e) {
  entries.push(e);
  while (entries.length > FEED_MAX) entries.shift();
  if (!pass(e)) { $("feedCount").textContent = `보관 ${entries.length} (최대 ${FEED_MAX})`; return; }
  if ($("feed").querySelector(".empty")) $("feed").replaceChildren();
  $("feed").append(lineEl(e));
  while ($("feed").children.length > FEED_MAX) $("feed").firstChild.remove();
  scrollFeed();
}
function renderFilters() {
  $("platformFilters").replaceChildren(...PLATFORMS.map((p) => h("button", { class: `chip ${filters.platforms.includes(p) ? "on" : ""}`, style: `--c:var(--${p})`, onclick: () => {
    filters.platforms = filters.platforms.includes(p) ? filters.platforms.filter((x) => x !== p) : [...filters.platforms, p]; saveFilters(); renderFilters(); renderFeed(); } }, LABEL[p])));
  $("kindFilter").value = filters.kind; $("sourceFilter").value = filters.source;
}
const saveFilters = () => localStorage.setItem("lab.filters", JSON.stringify(filters));

// ---------- 로그 · 디버그 ----------
const logEl = (l) => h("div", { class: `logrow ${l.level}` }, `${time(l.at)} [${l.level}] ${l.platform ? `${l.platform} ` : ""}${l.message}`);
function addLog(l) { $("logs").append(logEl(l)); if (l.level === "error" && !tabIs("logs")) { unreadErr++; $("errBadge").hidden = false; } if ($("logs").children.length > 300) $("logs").firstChild.remove(); $("logs").scrollTop = $("logs").scrollHeight; }
const dbgEl = (d) => h("details", { class: "dbg", "data-p": d.platform ?? "" }, h("summary", {}, `${time(d.at)} · ${d.platform ?? "-"} · ${d.channel} · ${d.name}${d.summary ? ` — ${d.summary}` : ""}`), h("pre", {}, JSON.stringify(d.payload, null, 2) ?? "(본문 없음)"));
function addDebug(d) { const sel = $("debugPlatform").value; const el = dbgEl(d); if (sel && d.platform !== sel) el.hidden = true; $("debug").append(el); if ($("debug").children.length > 300) $("debug").firstChild.remove(); if (!el.hidden && tabIs("debug")) $("debug").scrollTop = $("debug").scrollHeight; }
const tabIs = (t) => document.querySelector(".tabs .on").dataset.tab === t;

// ---------- 초기화 ----------
function wire() {
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
    for (const t of ["feed", "logs", "debug", "yt"]) $(`tab-${t}`).hidden = t !== b.dataset.tab;
    if (b.dataset.tab === "yt") ytStart(); else ytStop();
    if (b.dataset.tab === "logs") { unreadErr = 0; $("errBadge").hidden = true; }
  }));
  $("kindFilter").onchange = (e) => { filters.kind = e.target.value; saveFilters(); renderFeed(); };
  $("sourceFilter").onchange = (e) => { filters.source = e.target.value; saveFilters(); renderFeed(); };
  $("clearFeed").onclick = act(async () => { await api("POST", "/api/clear", {}); entries.length = 0; renderFeed(); });
  $("clearLogs").onclick = () => $("logs").replaceChildren();
  $("clearDebug").onclick = act(async () => { await api("POST", "/api/clear", { what: "debug" }); $("debug").replaceChildren(); $("logs").replaceChildren(); });
  $("autoMock").onchange = act((e) => api("POST", "/api/mock/auto", { enabled: $("autoMock").checked }));
  $("debugPlatform").replaceChildren(h("option", { value: "" }, "전체"), ...PLATFORMS.map((p) => h("option", { value: p }, LABEL[p])));
  $("debugPlatform").onchange = () => { const s = $("debugPlatform").value; document.querySelectorAll("#debug .dbg").forEach((el) => (el.hidden = !!s && el.dataset.p !== s)); };
}

async function boot() {
  wire(); renderFilters();
  const q = new URLSearchParams(location.search);
  if (q.has("link")) {
    const label = LABEL[q.get("platform")] ?? q.get("platform");
    const outcome = { LINKED: "연결", RELINKED: "다시 인증", CHANGED: "계정 변경" }[q.get("outcome")] ?? "연결";
    toast(q.get("link") === "ok" ? `${label} ${outcome} 완료` : `${label} 연결 실패 — 오류 로그 탭을 확인하세요`, q.get("link") === "ok" ? "ok" : "fail");
    history.replaceState(null, "", "/");
  }
  state = await api("GET", "/api/state"); renderCards();
  const feed = await api("GET", "/api/feed"); entries.push(...feed.entries); renderFeed();
  const dbg = await api("GET", "/api/debug"); dbg.logs.forEach(addLog); dbg.events.forEach(addDebug); unreadErr = 0; $("errBadge").hidden = true;
  const es = new EventSource("/api/stream");
  es.addEventListener("feed", (m) => addEntry(JSON.parse(m.data)));
  es.addEventListener("state", (m) => { state = JSON.parse(m.data); renderCards(); });
  es.addEventListener("log", (m) => addLog(JSON.parse(m.data)));
  es.addEventListener("debug", (m) => addDebug(JSON.parse(m.data)));
  es.onerror = () => toast("서버와 연결이 끊겼어요. 서버가 켜져 있는지 확인하세요.", "fail");
}
// ---------- YouTube 봇(발송 · 명령어 · 타이머) ----------
let yt = null, ytTimer = null, ytDraft = null;
const ytStop = () => { clearInterval(ytTimer); ytTimer = null; };
function ytStart() { ytLoad(); clearInterval(ytTimer); ytTimer = setInterval(ytLoad, 2000); }
async function ytLoad() {
  try { yt = await api("GET", "/api/youtube/bot"); } catch (e) { return; }
  if (!ytDraft) ytDraft = { commands: structuredClone(yt.bot.commands), timers: structuredClone(yt.bot.timers.items.map(({ id, text, intervalSec, enabled }) => ({ id, text, intervalSec, enabled }))), respondToOwner: yt.bot.respondToOwner };
  ytRender();
}
const ytAct = (fn) => async () => { try { await fn(); await ytLoad(); } catch (e) { toast(e.message, "fail"); await ytLoad(); } };
const kv = (k, v, cls = "") => h("tr", {}, h("th", {}, k), h("td", { class: cls }, v));
function ytRender() {
  const s = yt, u = s.usage, pct = Math.min(100, Math.round((u.units / u.budget) * 100));
  const conn = s.connection;
  const status = h("table", { class: "yttable" },
    kv("YouTube 연결", !s.configured ? ".env 에 YOUTUBE_OAUTH_CLIENT_ID/_SECRET 이 없어요" : conn ? `${conn.account} (${conn.channel}) · 연결 ${conn.connection} · 수집 ${conn.collect}` : "연결 안 됨 — 왼쪽 카드에서 YouTube 를 먼저 연결하세요", conn ? "ok" : "warn"),
    kv("방송 채팅 감지", s.liveChatDetected ? "감지됨(발송 대상 있음)" : s.waitingBroadcast ? "진행 중인 방송 없음(대기)" : "아직 없음", s.liveChatDetected ? "ok" : "warn"),
    kv("발송 권한", s.scope.connected ? (s.scope.canSend ? `있음 (${s.scope.scopes.join(", ")})` : `없음 — 현재 ${s.scope.scopes.join(", ") || "(알 수 없음)"} / 필요: ${s.scope.required}`) : "-", s.scope.canSend ? "ok" : "bad"),
    kv("발송 방식", h("span", {}, h("select", { onchange: (e) => ytAct(() => api("PUT", "/api/youtube/mode", { mode: e.target.value }))() }, ...s.bot.modes.map((m) => h("option", { value: m.id, selected: m.id === s.bot.mode, disabled: !m.available }, m.label + (m.available ? "" : " — 사용 불가"))))), h("div", { class: "hint" }, s.bot.modes.find((m) => m.id === s.bot.mode)?.note ?? "", " 비공식 방식: ", s.bot.modes[2].note)),
    kv("API 사용량(오늘, PT 기준)", h("span", {}, `${u.units.toLocaleString()} / ${u.budget.toLocaleString()} units (${pct}%) · 남음 ${u.remaining.toLocaleString()}${u.denied ? ` · 예산 초과로 거절 ${u.denied}회` : ""}`, h("div", { class: `ytbar ${pct > 90 ? "bad" : pct > 60 ? "warn" : ""}` }, h("i", { style: `width:${pct}%` })))),
    kv("호출 내역", u.calls.length ? u.calls.map((c) => `${c.label} ×${c.count} = ${c.subtotal}`).join(" · ") : "아직 없음"),
    kv("예상", `수신 폴링만으로 시간당 약 ${s.estimate.pollUnitsPerHour.toLocaleString()} units(최소 간격 ${s.estimate.minPollMs}ms 기준, 서버가 더 늦게 주면 줄어듦) · 발송 1건 ${s.estimate.insertUnits} units · 타이머 24시간 가동 시 하루 ${s.bot.timers.estimatedUnitsPerDay.toLocaleString()} units`),
    kv("이 PC 의 집계 한계", "이 lab 이 보낸 호출만 셉니다. 같은 Google Cloud 프로젝트의 다른 사용분은 Cloud Console 에서 확인하세요."));
  const consent = s.scope.connected && !s.scope.canSend ? h("div", { class: "ytrow" }, h("button", { class: "primary", onclick: ytAct(async () => { const r = await api("POST", "/api/youtube/consent"); location.href = r.authUrl; }) }, "발송 권한 추가 동의 (구글 화면으로 이동)"), h("span", { class: "hint" }, "youtube.force-ssl 권한을 추가로 동의합니다. 기존 연결은 유지됩니다.")) : null;
  $("ytStatus").replaceChildren(status, consent);
  // 자동 응답 · 타이머 켜짐 상태
  const a = s.bot.autoReply;
  $("ytAuto").replaceChildren(h("div", { class: "ytrow" },
    h("label", {}, h("input", { type: "checkbox", checked: a.enabled, onchange: (e) => { const on = e.target.checked; if (on && !confirm("명령어 자동 응답을 켜면 시청자 채팅에 실제로 답장이 올라갑니다. 테스트 방송에서만 켜세요. 켤까요?")) { e.target.checked = false; return; } ytAct(() => api("PUT", "/api/youtube/auto-reply", { enabled: on }))(); } }), " 명령어 자동 응답 켜기 (기본 꺼짐 · 켠 이후 들어온 채팅에만 응답)"),
    h("label", {}, h("input", { type: "checkbox", checked: ytDraft.respondToOwner, onchange: (e) => (ytDraft.respondToOwner = e.target.checked) }), " 방송자 본인 입력에도 응답(1계정 테스트용)"),
    h("span", { class: "hint" }, `전체 최소 간격 ${a.minGapSec}초 · 분당 최대 ${a.maxPerMin}건 · 봇이 보낸 글에는 응답하지 않음`)));
  const tc = s.bot.timers;
  $("ytTimerCtl").replaceChildren(h("div", { class: "ytrow" },
    h("button", { class: tc.running ? "" : "primary", onclick: ytAct(async () => { if (tc.running) await api("POST", "/api/youtube/timers/stop"); else { if (!confirm("타이머를 시작하면 설정한 주기마다 실제 채팅이 올라갑니다(첫 발송은 한 주기 뒤). 시작할까요?")) return; await api("PUT", "/api/youtube/timers", { items: ytDraft.timers }); await api("POST", "/api/youtube/timers/start"); } }) }, tc.running ? "타이머 중지" : "타이머 시작"),
    h("span", { class: tc.running ? "ok" : "hint" }, tc.running ? "실행 중 — " + tc.items.filter((t) => t.nextInSec !== null).map((t) => `다음 발송 ${t.nextInSec}초 후`).join(", ") : `중지됨 · 최소 주기 ${tc.minIntervalSec}초`)));
  const rows = s.bot.log;
  $("ytLog").replaceChildren(...(rows.length ? rows.map((l) => h("div", { class: `logrow ${l.ok ? "" : "error"}` }, `${time(l.at)} [${l.kind}] ${l.ok ? "성공" : "실패"} ${l.ok ? `(HTTP ${l.status}, ${l.units} units)` : `${l.code} · ${l.reason}${l.status ? ` (HTTP ${l.status})` : ""} — ${l.message}`} · "${l.preview}"`)) : [h("div", { class: "hint" }, "아직 발송 기록이 없어요.")]));
  if (!$("ytCmds").firstChild) ytRenderEditors();
}
function ytRenderEditors() {
  const D = ytDraft;
  const inp = (obj, key, type = "text", extra = {}) => h("input", { type, value: obj[key], ...extra, oninput: (e) => (obj[key] = type === "number" ? Number(e.target.value) : e.target.value) });
  const chk = (obj) => h("input", { type: "checkbox", checked: obj.enabled, onchange: (e) => (obj.enabled = e.target.checked) });
  $("ytCmds").replaceChildren(h("table", { class: "yttable" }, h("tr", {}, ...["사용", "명령어", "응답 문구(최대 200자)", "쿨다운(초)", ""].map((t) => h("th", {}, t))),
    ...D.commands.map((c, i) => h("tr", {}, h("td", {}, chk(c)), h("td", {}, inp(c, "trigger")), h("td", {}, inp(c, "response", "text", { maxlength: 200 })), h("td", {}, inp(c, "cooldownSec", "number", { min: 5, style: "width:70px" })), h("td", {}, h("button", { class: "ghost", onclick: () => { D.commands.splice(i, 1); ytRenderEditors(); } }, "삭제"))))),
    h("div", { class: "ytrow" }, h("button", { class: "ghost", onclick: () => { D.commands.push({ id: "", trigger: "!안녕", response: "안녕하세요!", enabled: true, cooldownSec: 30 }); ytRenderEditors(); } }, "+ 명령어 추가"),
      h("button", { class: "primary", onclick: ytAct(async () => { await api("PUT", "/api/youtube/commands", { items: D.commands, respondToOwner: D.respondToOwner }); ytDraft = null; $("ytCmds").replaceChildren(); $("ytTimers").replaceChildren(); toast("명령어를 저장했어요", "ok"); }) }, "명령어 저장")));
  $("ytTimers").replaceChildren(h("table", { class: "yttable" }, h("tr", {}, ...["사용", "메시지(최대 200자)", "주기(초, 최소 30)", ""].map((t) => h("th", {}, t))),
    ...D.timers.map((t, i) => h("tr", {}, h("td", {}, chk(t)), h("td", {}, inp(t, "text", "text", { maxlength: 200 })), h("td", {}, inp(t, "intervalSec", "number", { min: 30, style: "width:90px" })), h("td", {}, h("button", { class: "ghost", onclick: () => { D.timers.splice(i, 1); ytRenderEditors(); } }, "삭제"))))),
    h("div", { class: "ytrow" }, h("button", { class: "ghost", onclick: () => { D.timers.push({ id: "", text: "공지 메시지", intervalSec: 300, enabled: true }); ytRenderEditors(); } }, "+ 타이머 추가"),
      h("button", { class: "primary", onclick: ytAct(async () => { await api("PUT", "/api/youtube/timers", { items: D.timers }); ytDraft = null; $("ytCmds").replaceChildren(); $("ytTimers").replaceChildren(); toast("타이머를 저장했어요", "ok"); }) }, "타이머 저장")));
}
$("ytText").oninput = () => ($("ytCount").textContent = `${Array.from($("ytText").value).length}/200`);
$("ytSend").onclick = async () => {
  try { await api("POST", "/api/youtube/send", { text: $("ytText").value }); $("ytText").value = ""; $("ytText").oninput(); toast("발송했어요", "ok"); } catch (e) { toast(e.message, "fail"); }
  ytLoad();
};

boot().catch((e) => toast(e.message, "fail"));
