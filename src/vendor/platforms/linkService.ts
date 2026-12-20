// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/linkService.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { randomBytes } from "node:crypto";
import type { Member } from "../context.ts";
import { HttpError } from "../errors.ts";
import type { Logger } from "../logger.ts";
import type { ConnectionStore } from "./connectionStore.ts";
import type { CredentialBox } from "./credentialBox.ts";
import type { CollectorManager } from "./manager.ts";
import type { OAuthProvider } from "./providers.ts";
import { viewOf, type ConnectionView } from "./registry.ts";
import type { LinkablePlatform, PlatformConnection, PlatformCredentials } from "./types.ts";

/**
 * 플랫폼 연결 관리 업무 (방송자가 하는 일: 연결 시작 · OAuth 마무리 · 연결 해제 · 상태 보기).
 * - 연결 시작: 서명한 state(회원 · 플랫폼 · 만료 10분 · 난수)를 담아 제공자의 동의 화면 주소를 줍니다.
 * - 마무리(콜백): state 서명 · 만료를 확인하고, 코드를 토큰으로 바꾸고, 채널 정보를 읽고, 토큰을 봉해 저장합니다. 세션 쿠키에 기대지 않고 state만 믿으므로
 *   제공자 화면에서 돌아올 때 로그인 쿠키가 없어도 같은 방송자의 연결로만 저장됩니다.
 * - 연결 해제: 수집기를 멈추고(임대 해제까지 기다림), 제공자에 토큰 폐기를 요청하고(실패해도 진행), 행(봉한 토큰 포함)을 지웁니다. 이미 받은 채팅 줄은 보관 규칙대로 남습니다.
 *   다른 서버에서 돌던 수집은 임대 점검(20초) 때 행이 사라진 것을 보고 스스로 멈춥니다.
 * - 다시 인증 · 계정 바꾸기: 같은 연결 시작 → 마무리 흐름을 다시 탑니다. 같은 채널이면 다시 인증, 다른 채널이면 계정 변경이며 예전 계정의 토큰은 폐기합니다.
 *   수집 켜짐/꺼짐 선택은 그대로 이어집니다.
 * - 수집 켜기 · 끄기: 연결은 유지한 채 수집만 멈추고 다시 시작합니다(`setCollecting`).
 * 이 서비스는 통합 채팅 전용이 아닙니다 — 후원 · TTS · 방송 통계 같은 다른 기능도 같은 연결(회원 × 플랫폼)을 읽어 씁니다(docs/platform-connections.md).
 * 토큰 · 코드 · state는 로그와 응답에 남기지 않습니다.
 */
/** 연결(계정) 상태와 수집 상태를 나눠 보여 주는 한 줄 (registry.ts viewOf) */
export type LinkView = ConnectionView;
export type LinkOutcome = "LINKED" | "RELINKED" | "CHANGED";

export type PlatformLinkService = {
  /** 이 서버에서 연결할 수 있는 플랫폼(앱 자격증명이 설정된 것) */
  linkable(): LinkablePlatform[];
  begin(member: Member, platform: LinkablePlatform): { authUrl: string };
  complete(platform: LinkablePlatform, input: { code: string | null; state: string | null; denied: boolean }): Promise<{ ok: boolean; memberUid: string | null; outcome?: LinkOutcome }>;
  disconnect(member: Member, platform: LinkablePlatform): Promise<void>;
  /** 연결은 두고 수집만 켜거나 끈다. 연결이 없으면 404, 다시 인증이 필요한 연결을 켜면 409 */
  setCollecting(member: Member, platform: LinkablePlatform, enabled: boolean): Promise<LinkView>;
  list(memberUid: string): Promise<LinkView[]>;
};

export type LinkServiceDeps = {
  store: ConnectionStore;
  box: CredentialBox;
  providers: Partial<Record<LinkablePlatform, OAuthProvider>>;
  /** 제공자가 돌려보낼 우리 주소(`https://…/api/v1/unified-chat/oauth/{platform}/callback`)를 만드는 기준 출처 */
  redirectBase: string;
  manager: Pick<CollectorManager, "stopLocal" | "sync"> | null;
  logger: Logger;
  now?: () => number;
};

export const STATE_TTL_MS = 10 * 60 * 1000;
export const redirectUriOf = (base: string, platform: LinkablePlatform): string => `${base.replace(/\/+$/, "")}/api/v1/unified-chat/oauth/${platform}/callback`;


export function platformLinkService(deps: LinkServiceDeps): PlatformLinkService {
  const now = deps.now ?? Date.now;
  const providerOf = (platform: LinkablePlatform): OAuthProvider => {
    const provider = deps.providers[platform];
    if (!provider) throw new HttpError(503, "NOT_READY", "이 플랫폼 연결은 아직 준비되지 않았어요.");
    return provider;
  };
  const revokeQuietly = async (platform: LinkablePlatform, secretEnc: string): Promise<void> => {
    const plain = deps.box.open(secretEnc);
    const provider = deps.providers[platform];
    if (plain === null || !provider) return;
    await provider.revoke(JSON.parse(plain) as PlatformCredentials).catch((error: unknown) => deps.logger.error("unichat revoke failed", { platform, message: error instanceof Error ? error.message.slice(0, 80) : "unknown" }));
  };
  const stateOf = (member: Member, platform: LinkablePlatform): string =>
    deps.box.sign(JSON.stringify({ u: member.memberUid, m: member.mid, p: platform, n: randomBytes(12).toString("base64url"), e: now() + STATE_TTL_MS }));
  const readState = (state: string | null, platform: LinkablePlatform): { u: string; m: string } | null => {
    const payload = state ? deps.box.verify(state) : null;
    if (payload === null) return null;
    try {
      const s = JSON.parse(payload) as { u?: unknown; m?: unknown; p?: unknown; e?: unknown };
      return typeof s.u === "string" && typeof s.m === "string" && s.p === platform && typeof s.e === "number" && s.e > now() ? { u: s.u, m: s.m } : null;
    } catch {
      return null;
    }
  };

  return {
    linkable: () => (Object.keys(deps.providers) as LinkablePlatform[]),

    begin(member, platform) {
      return { authUrl: providerOf(platform).authUrl(stateOf(member, platform), redirectUriOf(deps.redirectBase, platform)) };
    },

    async complete(platform, { code, state, denied }) {
      const who = readState(state, platform);
      if (!who) return { ok: false, memberUid: null };
      if (denied || !code) return { ok: false, memberUid: who.u };
      try {
        const provider = providerOf(platform);
        const credentials: PlatformCredentials = await provider.exchange(code, state ?? "", redirectUriOf(deps.redirectBase, platform), now());
        const channel = await provider.channel(credentials.accessToken);
        const connection: PlatformConnection = {
          memberUid: who.u,
          memberMid: who.m,
          platform,
          channelId: channel.channelId,
          channelTitle: Array.from(channel.channelTitle).slice(0, 100).join(""),
          secretEnc: deps.box.seal(JSON.stringify(credentials)),
          status: "CONNECTING",
          collectEnabled: true,
          lastError: null
        };
        // 다시 연결하는 경우: 예전 수집을 멈추고 행을 지운 뒤 새로 넣는다(덮어쓰기 문법 없이 한 문장씩)
        const before = await deps.store.get(who.u, platform);
        await deps.manager?.stopLocal(who.u, platform);
        if (before) {
          connection.collectEnabled = before.collectEnabled;
          // 계정이 바뀌면 예전 계정의 토큰은 더 쓸 일이 없으니 폐기한다(같은 계정의 다시 인증은 새 토큰이 이어받는다)
          if (before.channelId !== connection.channelId) await revokeQuietly(platform, before.secretEnc);
          await deps.store.remove(who.u, platform);
        }
        await deps.store.insert(connection);
        void deps.manager?.sync().catch(() => undefined);
        return { ok: true, memberUid: who.u, outcome: !before ? "LINKED" : before.channelId === connection.channelId ? "RELINKED" : "CHANGED" };
      } catch (error) {
        deps.logger.error("unichat link failed", { platform, message: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
        return { ok: false, memberUid: who.u };
      }
    },

    async disconnect(member, platform) {
      const connection = await deps.store.get(member.memberUid, platform);
      if (!connection) return;
      // 1) 수집기를 멈추고 임대가 풀릴 때까지 기다린다 2) 제공자에 토큰 폐기 요청 3) 봉한 토큰이 든 행을 지운다
      await deps.manager?.stopLocal(member.memberUid, platform);
      await revokeQuietly(platform, connection.secretEnc);
      await deps.store.remove(member.memberUid, platform);
    },

    async setCollecting(member, platform, enabled) {
      const connection = await deps.store.get(member.memberUid, platform);
      if (!connection) throw new HttpError(404, "NOT_FOUND", "연결된 계정이 없어요.");
      if (enabled && connection.status === "REAUTH") throw new HttpError(409, "CONFLICT", "다시 연결해야 수집할 수 있어요.");
      if (!enabled) await deps.manager?.stopLocal(member.memberUid, platform);
      await deps.store.setCollect(member.memberUid, platform, enabled);
      if (enabled) void deps.manager?.sync().catch(() => undefined);
      const after = await deps.store.get(member.memberUid, platform);
      if (!after) throw new HttpError(404, "NOT_FOUND", "연결된 계정이 없어요.");
      return viewOf(after);
    },

    async list(memberUid) {
      const rows = await deps.store.list(memberUid);
      return rows.map(viewOf);
    },
  };
}
