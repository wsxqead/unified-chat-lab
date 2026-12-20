// [LAB SHIM] 원본 errors.ts 는 koa · 데이터 계층에 묶여 있어 linkService 가 쓰는 HttpError 만 같은 모양으로 다시 둔다.
export class HttpError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
