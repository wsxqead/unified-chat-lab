import { test } from "node:test";
import assert from "node:assert/strict";
import { maskValue, maskPayload, maskText, maskId } from "../src/lab/mask.ts";

test("비밀 키는 값 전체를 가리고 식별자는 일부만 남긴다", () => {
  const out = maskValue({ accessToken: "abc123SECRET", refresh_token: "r", sessionKey: "sess-1", senderChannelId: "c0ffee1234567890abcdef", content: "안녕", nested: { Authorization: "Bearer xyz1234567890", client_secret: "s" } });
  assert.equal(out.accessToken, "••••");
  assert.equal(out.refresh_token, "••••");
  assert.equal(out.sessionKey, "••••");
  assert.equal(out.nested.Authorization, "••••");
  assert.equal(out.nested.client_secret, "••••");
  assert.equal(out.senderChannelId, "c0ff…ef");
  assert.equal(out.content, "안녕");
});
test("URL 쿼리 · Bearer · 긴 토큰 모양 문자열을 가린다", () => {
  assert.equal(maskText("wss://ssio.example/socket.io?auth=SECRETVALUE&EIO=3"), "wss://ssio.example/socket.io?auth=••••&EIO=3");
  assert.equal(maskText("Authorization failed for Bearer abcdefghijkl1234"), "Authorization failed for Bearer ••••");
  assert.equal(maskText("a".repeat(40)), "••••");
  assert.notEqual(maskText("그냥 채팅 메시지입니다 길어도 공백이 있으면 그대로"), "••••");
});
test("JSON 문자열 payload 도 필드별로 마스킹한다", () => {
  const out = maskPayload(JSON.stringify({ type: "connected", data: { sessionKey: "k-123" } }));
  assert.equal(out.data.sessionKey, "••••");
});
test("maskId 는 짧은 값도 전부 드러내지 않는다", () => {
  assert.equal(maskId("abc"), "ab…");
});
test("깊은 객체 · 긴 문자열을 잘라 낸다", () => {
  const out = maskValue({ text: "가".repeat(1000) });
  assert.ok(Array.from(out.text).length < 400);
});
