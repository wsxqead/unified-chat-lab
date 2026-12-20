import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ConnectionStore } from "../vendor/platforms/connectionStore.ts";
import { LINK_STATUSES, LINKABLE_PLATFORMS, type LinkablePlatform, type PlatformConnection } from "../vendor/platforms/types.ts";

/**
 * 연결 저장소(원본 `ConnectionStore` 인터페이스)의 파일 구현 — 회사 DB 대신 data/connections.json 한 파일.
 * 파일에는 **봉한 토큰(secretEnc, AES-256-GCM)** 만 들어가고 평문 토큰은 없다. 봉하는 키는 이 PC 의 LAB_CRED_KEY 라 다른 PC 에 옮겨도 열리지 않는다(그 PC 에서 다시 연결).
 */
const trimError = (text: string | null): string | null => (text === null ? null : Array.from(text).slice(0, 120).join(""));
const keyOf = (uid: string, platform: string): string => `${uid}:${platform}`;

export function fileConnectionStore(file: string, onChange: (event: { type: "status" | "collect" | "insert" | "remove"; platform: LinkablePlatform; detail: string }) => void = () => {}): ConnectionStore {
  const rows = new Map<string, PlatformConnection>();
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as PlatformConnection[];
      for (const c of parsed) if (([...LINKABLE_PLATFORMS, "TOONATION"] as readonly string[]).includes(c.platform)) rows.set(keyOf(c.memberUid, c.platform), { ...c, status: (LINK_STATUSES as readonly string[]).includes(c.status) ? c.status : "ERROR" });
    } catch {
      /* 깨진 파일은 빈 상태로 시작(다시 연결) */
    }
  }
  const save = (): void => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify([...rows.values()], null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    async get(uid, platform) {
      const c = rows.get(keyOf(uid, platform));
      return c ? { ...c } : null;
    },
    async list(uid) {
      return [...rows.values()].filter((c) => c.memberUid === uid).map((c) => ({ ...c }));
    },
    async listKeys() {
      return [...rows.values()].filter((c) => c.collectEnabled && c.status !== "REAUTH").map((c) => ({ memberUid: c.memberUid, platform: c.platform }));
    },
    async insert(c) {
      if (rows.has(keyOf(c.memberUid, c.platform))) throw new Error("duplicate connection");
      rows.set(keyOf(c.memberUid, c.platform), { ...c });
      save();
      onChange({ type: "insert", platform: c.platform, detail: `계정 연결 저장(${c.channelTitle})` });
    },
    async remove(uid, platform) {
      const had = rows.delete(keyOf(uid, platform));
      if (had) {
        save();
        onChange({ type: "remove", platform, detail: "연결 정보 삭제" });
      }
      return had;
    },
    async saveSecret(uid, platform, secretEnc) {
      const c = rows.get(keyOf(uid, platform));
      if (c) {
        c.secretEnc = secretEnc;
        save();
      }
    },
    async setStatus(uid, platform, status, lastError) {
      const c = rows.get(keyOf(uid, platform));
      if (!c) return;
      c.status = status;
      c.lastError = trimError(lastError);
      save();
      onChange({ type: "status", platform, detail: lastError ? `${status}: ${trimError(lastError)}` : status });
    },
    async setCollect(uid, platform, enabled) {
      const c = rows.get(keyOf(uid, platform));
      if (!c) return false;
      c.collectEnabled = enabled;
      if (enabled && c.status !== "REAUTH") {
        c.status = "CONNECTING";
        c.lastError = null;
      }
      save();
      onChange({ type: "collect", platform, detail: enabled ? "수집 시작" : "수집 중지" });
      return true;
    }
  };
}
