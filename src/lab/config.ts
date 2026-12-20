import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** .env (node --env-file 로 process.env 에 이미 올라와 있음) 읽기. 비밀값은 이 객체 밖으로 내보내지 않는다(화면 · 로그는 "설정됨/아님"만) */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const DATA_DIR = process.env.LAB_DATA_DIR ? resolve(process.env.LAB_DATA_DIR) : join(ROOT, "data");

export type LabConfig = {
  host: string;
  port: number;
  /** OAuth 가 돌아올 출처. 플랫폼 앱에 등록한 리디렉션 URI 의 앞부분 */
  redirectBase: string;
  credKey: string;
  youtube: { clientId: string; clientSecret: string } | null;
  chzzk: { clientId: string; clientSecret: string } | null;
  youtubeQuotaBudget: number;
  youtubeMinPollMs: number;
  chzzkDonation: boolean;
  /** 투네이션 위젯 수신(비공식 프로토콜). 직접 켠 경우에만 */
  toonation: boolean;
  flextv: { memberUid: string; bjid: string; eventToken: string | null } | null;
  dataDir: string;
};

const num = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n > 0 ? n : fallback;
};
const pair = (id: string | undefined, secret: string | undefined): { clientId: string; clientSecret: string } | null =>
  id && secret ? { clientId: id.trim(), clientSecret: secret.trim() } : null;

/** 토큰 봉하기 키: .env 의 LAB_CRED_KEY, 없으면 data/ 에 한 번 만들어 둔다(PC 마다 따로 — 저장된 연결은 그 PC 에서만 열린다) */
function credKeyOf(dataDir: string): string {
  const fromEnv = process.env.LAB_CRED_KEY?.trim();
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error("LAB_CRED_KEY 는 32자 이상이어야 해요.");
    return fromEnv;
  }
  const file = join(dataDir, ".cred-key");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(dirname(file), { recursive: true });
  const fresh = randomBytes(32).toString("base64url");
  writeFileSync(file, fresh, { mode: 0o600 });
  return fresh;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LabConfig {
  const port = num(env.PORT, 4173);
  const host = env.HOST?.trim() || "127.0.0.1";
  const flextvUid = env.FLEXTV_MEMBER_UID?.trim();
  return {
    host,
    port,
    redirectBase: (env.PLATFORM_OAUTH_REDIRECT_BASE?.trim() || `http://localhost:${port}`).replace(/\/+$/, ""),
    credKey: credKeyOf(DATA_DIR),
    youtube: pair(env.YOUTUBE_OAUTH_CLIENT_ID, env.YOUTUBE_OAUTH_CLIENT_SECRET),
    chzzk: pair(env.CHZZK_CLIENT_ID, env.CHZZK_CLIENT_SECRET),
    youtubeQuotaBudget: num(env.YOUTUBE_QUOTA_BUDGET, 9000),
    youtubeMinPollMs: num(env.YOUTUBE_MIN_POLL_MS, 5000),
    toonation: env.TOONATION_ENABLED?.trim().toLowerCase() === "on",
    chzzkDonation: env.CHZZK_DONATION?.trim().toLowerCase() === "on",
    flextv: flextvUid && /^[1-9]\d{0,18}$/.test(flextvUid) ? { memberUid: flextvUid, bjid: env.FLEXTV_BJID?.trim() || "lab", eventToken: env.FLEXTV_EVENT_TOKEN?.trim() || null } : null,
    dataDir: DATA_DIR
  };
}
