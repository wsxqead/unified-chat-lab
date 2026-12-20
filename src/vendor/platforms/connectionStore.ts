// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/connectionStore.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import type { SqlDb, SqlRow } from "../data/mysql.ts";
import { LINK_STATUSES, LINKABLE_PLATFORMS, type LinkablePlatform, type LinkStatus, type PlatformConnection } from "./types.ts";

/**
 * 플랫폼 연결 저장소 (`flextv_helper.platform_connection`, sql/migrations/0007). 회원마다 플랫폼 하나에 연결 하나.
 * 모든 쓰기 · 읽기가 memberUid를 조건에 넣어 다른 방송자의 연결에는 닿지 않습니다. onConflict · 트랜잭션 없이 한 문장씩만 씁니다.
 */
export type ConnectionKey = { memberUid: string; platform: LinkablePlatform };

export type ConnectionStore = {
  get(memberUid: string, platform: LinkablePlatform): Promise<PlatformConnection | null>;
  list(memberUid: string): Promise<PlatformConnection[]>;
  /** 수집기가 시작할 대상(토큰 없이 키만): 수집이 켜져 있고 다시 인증이 필요하지 않은 연결 */
  listKeys(): Promise<ConnectionKey[]>;
  /** 같은 (회원, 플랫폼)이 이미 있으면 SqlConstraintError — 호출한 쪽이 remove 뒤 다시 넣습니다 */
  insert(connection: PlatformConnection): Promise<void>;
  remove(memberUid: string, platform: LinkablePlatform): Promise<boolean>;
  saveSecret(memberUid: string, platform: LinkablePlatform, secretEnc: string): Promise<void>;
  setStatus(memberUid: string, platform: LinkablePlatform, status: LinkStatus, lastError: string | null): Promise<void>;
  /** 수집 켜기 · 끄기(연결은 그대로). 연결이 없으면 false */
  setCollect(memberUid: string, platform: LinkablePlatform, enabled: boolean): Promise<boolean>;
};

const COLUMNS = "member_uid, platform, member_mid, channel_id, channel_title, secret_enc, status, collect_enabled, last_error";

const toConnection = (r: SqlRow): PlatformConnection => ({
  memberUid: String(r.member_uid),
  platform: r.platform as LinkablePlatform,
  memberMid: String(r.member_mid),
  channelId: String(r.channel_id),
  channelTitle: String(r.channel_title),
  secretEnc: String(r.secret_enc),
  status: (LINK_STATUSES as readonly string[]).includes(String(r.status)) ? (r.status as LinkStatus) : "ERROR",
  collectEnabled: Number(r.collect_enabled ?? 1) !== 0,
  lastError: r.last_error === null || r.last_error === undefined ? null : String(r.last_error)
});

const trimError = (text: string | null): string | null => (text === null ? null : Array.from(text).slice(0, 120).join(""));

export function sqlConnectionStore(db: SqlDb): ConnectionStore {
  return {
    async get(memberUid, platform) {
      const rows = await db.select(`SELECT ${COLUMNS} FROM platform_connection WHERE member_uid = ? AND platform = ?`, [memberUid, platform]);
      return rows[0] ? toConnection(rows[0]) : null;
    },
    async list(memberUid) {
      const rows = await db.select(`SELECT ${COLUMNS} FROM platform_connection WHERE member_uid = ? ORDER BY platform`, [memberUid]);
      return rows.map(toConnection);
    },
    async listKeys() {
      const rows = await db.select("SELECT member_uid, platform FROM platform_connection WHERE collect_enabled = 1 AND status <> 'REAUTH' ORDER BY member_uid, platform", []);
      return rows.filter((r) => (LINKABLE_PLATFORMS as readonly string[]).includes(String(r.platform))).map((r) => ({ memberUid: String(r.member_uid), platform: r.platform as LinkablePlatform }));
    },
    async insert(c) {
      await db.execute(
        "INSERT INTO platform_connection (member_uid, platform, member_mid, channel_id, channel_title, secret_enc, status, collect_enabled, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))",
        [c.memberUid, c.platform, c.memberMid, c.channelId, c.channelTitle, c.secretEnc, c.status, c.collectEnabled ? 1 : 0, trimError(c.lastError)]
      );
    },
    async remove(memberUid, platform) {
      return (await db.execute("DELETE FROM platform_connection WHERE member_uid = ? AND platform = ?", [memberUid, platform])).affectedRows > 0;
    },
    async saveSecret(memberUid, platform, secretEnc) {
      await db.execute("UPDATE platform_connection SET secret_enc = ?, updated_at = UTC_TIMESTAMP(3) WHERE member_uid = ? AND platform = ?", [secretEnc, memberUid, platform]);
    },
    async setStatus(memberUid, platform, status, lastError) {
      await db.execute("UPDATE platform_connection SET status = ?, last_error = ?, updated_at = UTC_TIMESTAMP(3) WHERE member_uid = ? AND platform = ?", [status, trimError(lastError), memberUid, platform]);
    },
    async setCollect(memberUid, platform, enabled) {
      // 켤 때는 지난 오류 · 상태를 지우고 처음(CONNECTING)부터. REAUTH는 켠다고 풀리지 않으므로(다시 인증해야 함) 상태를 건드리지 않는다
      const sql = enabled
        ? "UPDATE platform_connection SET collect_enabled = 1, status = IF(status = 'REAUTH', status, 'CONNECTING'), last_error = IF(status = 'REAUTH', last_error, NULL), updated_at = UTC_TIMESTAMP(3) WHERE member_uid = ? AND platform = ?"
        : "UPDATE platform_connection SET collect_enabled = 0, updated_at = UTC_TIMESTAMP(3) WHERE member_uid = ? AND platform = ?";
      const found = await db.select("SELECT 1 AS x FROM platform_connection WHERE member_uid = ? AND platform = ?", [memberUid, platform]);
      if (found.length === 0) return false;
      await db.execute(sql, [memberUid, platform]);
      return true;
    }
  };
}

/** 시험 · DB가 없는 개발용. 프로세스 안에만 남습니다 */
export function memoryConnectionStore(): ConnectionStore {
  const rows = new Map<string, PlatformConnection>();
  const k = (uid: string, platform: string): string => `${uid}:${platform}`;
  return {
    async get(uid, platform) {
      const c = rows.get(k(uid, platform));
      return c ? { ...c } : null;
    },
    async list(uid) {
      return [...rows.values()].filter((c) => c.memberUid === uid).map((c) => ({ ...c }));
    },
    async listKeys() {
      return [...rows.values()].filter((c) => c.collectEnabled && c.status !== "REAUTH").map((c) => ({ memberUid: c.memberUid, platform: c.platform }));
    },
    async insert(c) {
      if (rows.has(k(c.memberUid, c.platform))) throw new Error("duplicate connection");
      rows.set(k(c.memberUid, c.platform), { ...c });
    },
    async remove(uid, platform) {
      return rows.delete(k(uid, platform));
    },
    async saveSecret(uid, platform, secretEnc) {
      const c = rows.get(k(uid, platform));
      if (c) c.secretEnc = secretEnc;
    },
    async setStatus(uid, platform, status, lastError) {
      const c = rows.get(k(uid, platform));
      if (c) {
        c.status = status;
        c.lastError = trimError(lastError);
      }
    },
    async setCollect(uid, platform, enabled) {
      const c = rows.get(k(uid, platform));
      if (!c) return false;
      c.collectEnabled = enabled;
      if (enabled && c.status !== "REAUTH") {
        c.status = "CONNECTING";
        c.lastError = null;
      }
      return true;
    }
  };
}
