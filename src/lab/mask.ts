/**
 * 디버그 화면 · 오류 로그용 마스킹. 수신 원문을 그대로 화면에 내보내지 않는다.
 * - 비밀(토큰 · 키 · 인증 코드 · state · 세션 키 등)은 값 전체를 가린다.
 * - 식별자(채널 id · 회원 id 등)는 앞 4자 + 끝 2자만 남긴다(같은 사람을 구분할 수 있게).
 * - URL 쿼리의 비밀 파라미터, `Bearer xxx`, 공백 없는 긴 토큰 모양 문자열도 가린다.
 * 채팅 글 · 닉네임은 그대로 둔다(수신 이벤트가 맞게 파싱되는지 보는 것이 디버그 화면의 목적).
 */
const SECRET_KEY = /(token|secret|authorization|password|passwd|cookie|sessionkey|apikey|api_key|signature|credential|widget|^auth$|^code$|^state$|^key$|_key$|key$)/i;
const ID_KEY = /(channelid|memberid|userid|^uid$|^mid$|bjid|donatorchannelid|senderchannelid|authorchannelid|externalid|account)$/i;
const SECRET_QUERY = /([?&](?:auth|access_token|refresh_token|token|key|code|state|sessionKey|client_secret|apikey)=)[^&#\s"']+/gi;
const PATH_KEY = /(\/)[A-Za-z0-9_-]{24,}(?=[/?#\s"']|$)/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const LONG_TOKEN = /^[A-Za-z0-9_\-.~+/=]{32,}$/;
const MAX_STRING = 300;
const MAX_DEPTH = 6;
const MAX_ITEMS = 30;

type Rec = Record<string, unknown>;
export const MASK = "••••";

export function maskId(value: string): string {
  const chars = Array.from(value);
  return chars.length <= 8 ? `${chars.slice(0, 2).join("")}…` : `${chars.slice(0, 4).join("")}…${chars.slice(-2).join("")}`;
}

export function maskText(value: string): string {
  let out = value.replace(PATH_KEY, `$1${MASK}`).replace(SECRET_QUERY, `$1${MASK}`).replace(BEARER, `Bearer ${MASK}`);
  if (LONG_TOKEN.test(out)) out = MASK;
  const chars = Array.from(out);
  return chars.length > MAX_STRING ? `${chars.slice(0, MAX_STRING).join("")}…(+${chars.length - MAX_STRING})` : out;
}

export function maskValue(value: unknown, key = "", depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (SECRET_KEY.test(key) && typeof value !== "boolean" && typeof value !== "number") return MASK;
  if (typeof value === "string") return ID_KEY.test(key) ? maskId(value) : maskText(value);
  if (typeof value === "number") return ID_KEY.test(key) ? maskId(String(value)) : value;
  if (typeof value === "boolean") return value;
  if (depth >= MAX_DEPTH) return "…";
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((v) => maskValue(v, key, depth + 1));
    return value.length > MAX_ITEMS ? [...items, `…(+${value.length - MAX_ITEMS})`] : items;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries.slice(0, 60)) {
      // 줄(ChatLine)의 작성자 id 도 식별자다
      if (k === "author" && typeof v === "object" && v !== null && typeof (v as Rec).id === "string") out[k] = maskValue({ ...(v as Rec), id: maskId((v as Rec).id as string) }, k, depth + 1);
      else out[k] = maskValue(v, k, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** 소켓 payload 는 객체 · JSON 문자열 둘 다 온다 — 문자열이면 JSON 으로 읽어 필드별로 마스킹 */
export function maskPayload(data: unknown): unknown {
  if (typeof data === "string") {
    try {
      return maskValue(JSON.parse(data));
    } catch {
      return maskText(data);
    }
  }
  return maskValue(data);
}
