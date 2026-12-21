import { createLab } from "./lab/app.ts";
import { loadConfig } from "./lab/config.ts";
import { createLabServer } from "./lab/server.ts";

const config = loadConfig();
const lab = createLab(config);
const server = createLabServer(lab);

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `포트 ${config.port} 를 이미 쓰고 있어요. .env 의 PORT 를 바꾸거나 다른 창을 닫으세요.` : `서버 오류: ${error.message}`);
  process.exit(1);
});
server.listen(config.port, config.host, () => {
  const status = (ok: boolean): string => (ok ? "설정됨" : "없음(.env)");
  console.log(`\nunified-chat-lab  http://localhost:${config.port}`);
  console.log(`  YouTube 앱 정보 : ${status(config.youtube !== null)}`);
  console.log(`  치지직 앱 정보  : ${status(config.chzzk !== null)}   (후원 수집: ${config.chzzkDonation ? "on · 미확인 규격" : "off"})`);
  console.log(`  FLEXTV 수신 회원: ${status(config.flextv !== null)}   POST http://localhost:${config.port}/event/message`);
  console.log(`  SOOP            : 실제 연동 비활성(규격 미확인) — 모의만 가능`);
  console.log(`  투네이션        : ${config.toonation ? "켜짐(TOONATION_ENABLED=on · 비공식 위젯 프로토콜)" : "실제 연동 꺼짐(기본) — 모의만 가능"}`);
  console.log(`  OAuth 리디렉션  : ${config.redirectBase}/api/v1/unified-chat/oauth/{YOUTUBE|CHZZK}/callback`);
  console.log("  종료: Ctrl+C\n");
});

let closing = false;
const shutdown = (): void => {
  if (closing) return;
  closing = true;
  server.close();
  void lab.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
