// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/tokenSource.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import type { Logger } from "../logger.ts";
import type { CredentialBox } from "./credentialBox.ts";
import type { ConnectionStore } from "./connectionStore.ts";
import type { OAuthProvider } from "./providers.ts";
import { ReauthRequiredError, type LinkablePlatform, type PlatformCredentials } from "./types.ts";

/**
 * 한 연결의 access token을 돌려주는 곳. 만료 60초 전이면 refresh해서 새 토큰(치지직은 새 refresh token까지)을 봉해 저장합니다.
 * 수집기는 연결마다 한 곳(임대 받은 인스턴스)에서만 돌기 때문에 일회용 refresh token을 두 곳이 동시에 쓰는 일이 없습니다.
 */
export type TokenSource = { accessToken(): Promise<string>; credentials(): Promise<PlatformCredentials> };

const EARLY_MS = 60_000;

export function tokenSource(
  key: { memberUid: string; platform: LinkablePlatform },
  deps: { store: ConnectionStore; box: CredentialBox; provider: OAuthProvider; now: () => number; logger: Logger }
): TokenSource {
  let cached: PlatformCredentials | null = null;
  const load = async (): Promise<PlatformCredentials> => {
    const connection = await deps.store.get(key.memberUid, key.platform);
    if (!connection) throw new ReauthRequiredError("연결이 없어요.");
    const plain = deps.box.open(connection.secretEnc);
    if (plain === null) throw new ReauthRequiredError();
    try {
      return JSON.parse(plain) as PlatformCredentials;
    } catch {
      throw new ReauthRequiredError();
    }
  };
  const credentials = async (): Promise<PlatformCredentials> => {
    const current = cached ?? (cached = await load());
    if (current.expiresAt - deps.now() > EARLY_MS) return current;
    const next = await deps.provider.refresh(current.refreshToken, deps.now());
    // 새 값을 먼저 봉해 저장한 뒤에 쓴다(저장 전에 죽으면 일회용 refresh token을 잃음 — 그때는 다시 연결)
    await deps.store.saveSecret(key.memberUid, key.platform, deps.box.seal(JSON.stringify(next)));
    cached = next;
    return next;
  };
  return { credentials, accessToken: async () => (await credentials()).accessToken };
}
