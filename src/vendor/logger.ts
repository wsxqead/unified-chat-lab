// [vendored] flextv-livehelper-ver2 feature/unified-chat@0359bff backend/src/logger.ts — 수정하지 마세요(import 확장자만 .ts로 바꿈). 갱신: npm run sync-vendor
import type { Context, Middleware } from "koa";

/** 최소 로거. 형식·수집 방식(JSON 로그, 외부 수집기)은 운영 환경이 정해지면 이 인터페이스 뒤에서 바꿉니다. */
export type Logger = {
  info(message: string, detail?: Record<string, unknown>): void;
  error(message: string, detail?: Record<string, unknown>): void;
};

export const consoleLogger: Logger = {
  info: (message, detail) => console.log(new Date().toISOString(), message, detail ?? ""),
  error: (message, detail) => console.error(new Date().toISOString(), message, detail ?? "")
};

export const silentLogger: Logger = { info: () => {}, error: () => {} };

/** 경로 안의 긴 토큰(OBS 키 등, 16자 이상 영숫자·`_`·`-`) */
const TOKEN_SEGMENT = /\/[A-Za-z0-9_-]{16,}(?=\/|$)/g;

/**
 * 로그에 남길 경로. OBS 키는 주소 자체가 비밀이라(`/pages/preset/{key}`) 실제 경로를 그대로 남기지 않습니다:
 * 라우트가 맞으면 그 틀(`/pages/preset/:key`), 아니면 긴 토큰 조각을 `/:redacted`로 바꾼 경로.
 */
export function logPath(ctx: Pick<Context, "path" | "_matchedRoute">): string {
  if (typeof ctx._matchedRoute === "string") return ctx._matchedRoute;
  return ctx.path.replace(TOKEN_SEGMENT, "/:redacted");
}

/** 요청 1건당 한 줄: requestId, method, path(logPath), status, 처리 시간(ms). 쿼리 문자열·본문·헤더는 남기지 않습니다(키·토큰 노출 방지). */
export function requestLogger(logger: Logger): Middleware {
  return async (ctx, next) => {
    const started = performance.now();
    try {
      await next();
    } finally {
      logger.info("request", {
        requestId: ctx.state.requestId,
        method: ctx.method,
        path: logPath(ctx),
        status: ctx.status,
        ms: Math.round(performance.now() - started)
      });
    }
  };
}
