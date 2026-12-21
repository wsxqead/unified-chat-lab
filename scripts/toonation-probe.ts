/**
 * 투네이션 본인 위젯 연결 진단(읽기 전용, 저장 없음).
 * 사용: PowerShell  $env:TOONATION_WIDGET_URL="https://toon.at/widget/alertbox/…"; node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/toonation-probe.ts
 * 주소 · payload · 메시지 본문은 출력하지 않는다. 단계(상태 코드 · 건수 · 호스트 · 메시지 code)만 출력한다.
 */
import { fetchPayload, wsConnector, type Trace } from "../src/lab/toonation.ts";
import { maskText } from "../src/lab/mask.ts";

const url = process.env.TOONATION_WIDGET_URL?.trim() ?? "";
if (!url) {
  console.error("TOONATION_WIDGET_URL 환경변수에 본인 위젯 주소를 넣어 주세요(출력되지 않습니다).");
  process.exit(2);
}
const waitMs = Number(process.env.TOONATION_PROBE_MS ?? 60_000);
const trace: Trace = (step, summary) => console.log(`[${step}] ${maskText(summary)}`);

try {
  const payload = await fetchPayload((u, init) => fetch(u, init), url, AbortSignal.timeout(30_000), trace);
  const host = process.env.TOONATION_SOCKET_HOST ?? "wss://ws.toon.at";
  console.log(`[socket] 연결 시도 ${host.replace(/^wss?:\/\//, "")}/•••• (대기 ${waitMs}ms)`);
  const codes: Record<string, number> = {};
  const beat: Record<string, number> = {};
  const t0 = Date.now();
  const sendBeat = process.env.TOONATION_PROBE_SEND_PING === "1"; // 기본은 보내지 않고 서버가 먼저 보내는지만 관찰한다
  await new Promise<void>((resolve) => {
    const sock = wsConnector(`${host}/${encodeURIComponent(payload)}`, {
      onStage: (t) => console.log(`[socket] ${t}`),
      onOpen: () => console.log("[socket] 열림"),
      onPong: () => console.log("[heartbeat] 제어 프레임 pong 수신(WebSocket 프로토콜 pong)"),
      onMessage: (text) => {
        if (text === "#ping" || text === "#pong") {
          const now = Date.now();
          console.log(`[heartbeat] 수신 텍스트 ${text} · 시작 후 ${now - t0}ms${beat[text] ? ` · 직전 ${text} 와 간격 ${now - beat[text]!}ms` : " · 첫 수신"}`);
          beat[text] = now;
          return;
        }
        let code = "(JSON 아님)";
        try { code = String((JSON.parse(text) as { code?: unknown }).code ?? "(code 없음)"); } catch { /* 본문은 출력하지 않음 */ }
        codes[code] = (codes[code] ?? 0) + 1;
      },
      onClose: (r) => { console.log(`[socket] 종료: ${r}`); resolve(); }
    });
    const t = sendBeat ? setInterval(() => { try { sock.send("#ping"); console.log("[heartbeat] 송신 텍스트 #ping"); } catch { /* 닫힘 */ } }, 12_000) : null;
    setTimeout(() => { if (t) clearInterval(t); sock.close(); resolve(); }, waitMs);
  });
  console.log(`[결과] 수신 메시지 code 별 건수: ${JSON.stringify(codes)}`);
} catch (error) {
  console.error(`[실패] ${maskText(error instanceof Error ? error.message : "원인 불명")}`);
  process.exit(1);
}
