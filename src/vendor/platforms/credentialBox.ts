// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/platforms/credentialBox.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * 플랫폼 토큰을 DB에 넣기 전에 봉하는 도구 (AES-256-GCM). 키는 PLATFORM_CRED_KEY(32자 이상)에서 용도별로 따로 만듭니다.
 * 봉한 값 모양: `v1.{iv}.{tag}.{암호문}` (base64url). 열 수 없으면(키가 바뀜 · 변조) null — 호출한 쪽이 "다시 연결"로 처리합니다.
 * OAuth state 서명도 같은 비밀값에서 다른 키(용도 문자열이 다름)로 만들어, 한쪽 값이 다른 용도로 쓰이지 않게 합니다.
 */
const derive = (secret: string, purpose: string): Buffer => Buffer.from(hkdfSync("sha256", secret, "", `flextv-helper:${purpose}:v1`, 32));
const b64 = (buf: Buffer): string => buf.toString("base64url");

export type CredentialBox = {
  seal(plain: string): string;
  open(sealed: string): string | null;
  /** `{본문}.{서명}` — 값이 바뀌었는지만 확인합니다(암호화 아님) */
  sign(payload: string): string;
  verify(signed: string): string | null;
};

export function credentialBox(secret: string): CredentialBox {
  if (secret.length < 32) throw new Error("PLATFORM_CRED_KEY must be at least 32 characters.");
  const key = derive(secret, "platform-credentials");
  const macKey = derive(secret, "platform-oauth-state");
  const mac = (text: string): Buffer => createHmac("sha256", macKey).update(text).digest();
  return {
    seal(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return ["v1", b64(iv), b64(cipher.getAuthTag()), b64(body)].join(".");
    },
    open(sealed) {
      const [version, iv, tag, body] = sealed.split(".");
      if (version !== "v1" || !iv || !tag || body === undefined) return null;
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
        decipher.setAuthTag(Buffer.from(tag, "base64url"));
        return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
      } catch {
        return null;
      }
    },
    sign: (payload) => `${b64(Buffer.from(payload, "utf8"))}.${b64(mac(payload))}`,
    verify(signed) {
      const [body, sig] = signed.split(".");
      if (!body || !sig) return null;
      const payload = Buffer.from(body, "base64url").toString("utf8");
      const expected = mac(payload);
      const given = Buffer.from(sig, "base64url");
      return given.length === expected.length && timingSafeEqual(given, expected) ? payload : null;
    }
  };
}
