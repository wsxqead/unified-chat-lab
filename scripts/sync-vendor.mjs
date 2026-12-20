// flextv-livehelper-ver2 (feature/unified-chat) 의 플랫폼 어댑터 · 이벤트 규격을 src/vendor/ 로 복사한다.
// 원본은 읽기만 한다(수정하지 않음). 복사본은 import 확장자만 .js → .ts 로 바꾼다(Node 의 TS 타입 제거 실행용). 그 밖의 내용은 원본 그대로.
// 사용: node scripts/sync-vendor.mjs [원본 저장소 경로]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(process.argv[2] ?? process.env.FLEXTV_SRC ?? "C:/Users/zsx52/OneDrive/바탕 화면/flextv-livehelper-ver2");
const FILES = [
  "logger.ts",
  "platforms/chzzk.ts", "platforms/collector.ts", "platforms/connectionStore.ts", "platforms/credentialBox.ts", "platforms/eioClient.ts",
  "platforms/linkService.ts", "platforms/manager.ts", "platforms/providers.ts", "platforms/registry.ts", "platforms/runtime.ts",
  "platforms/tokenSource.ts", "platforms/types.ts", "platforms/youtube.ts",
  "unifiedChat/types.ts", "unifiedChat/fromFlextv.ts"
];
const git = (...args) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
const branch = git("rev-parse", "--abbrev-ref", "HEAD");
const commit = git("rev-parse", "HEAD");
if (branch !== "feature/unified-chat") console.warn(`경고: 원본 브랜치가 feature/unified-chat 이 아니라 ${branch} 입니다.`);
if (git("status", "--porcelain", "--", "backend/src") !== "") console.warn("경고: 원본 backend/src 에 커밋되지 않은 변경이 있습니다(복사본에 포함됩니다).");

const manifest = { sourceBranch: branch, sourceCommit: commit, syncedAt: new Date().toISOString(), files: {} };
for (const rel of FILES) {
  const original = readFileSync(join(source, "backend/src", rel), "utf8");
  const rewritten = original.replace(/(from\s+["'])(\.{1,2}\/[^"']+)\.js(["'])/g, "$1$2.ts$3");
  const header = `// [vendored] flextv-livehelper-ver2 ${branch}@${commit.slice(0, 7)} backend/src/${rel} — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor\n`;
  const out = join(root, "src/vendor", rel);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, header + rewritten);
  manifest.files[rel] = createHash("sha256").update(original).digest("hex").slice(0, 16);
}
writeFileSync(join(root, "src/vendor/VENDOR.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`복사 완료: ${FILES.length}개 파일, 원본 ${branch}@${commit.slice(0, 7)}`);
