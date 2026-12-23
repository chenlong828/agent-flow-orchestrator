import {
  AppError,
  ClientObservabilityHttpError,
  ClientObservabilityInvalidError,
} from "../../core/kernel/index.ts";

export type JsonValue = Record<string, unknown> | unknown[];

export function json(
  data: JsonValue | string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

export type ImageContent = {
  stream: ReadableStream<Uint8Array>;
  sizeBytes: number;
  mediaType: string;
  sha256?: string;
  name: string;
};

function imageHeaders(content: ImageContent): Record<string, string> {
  return {
    "content-type": content.mediaType,
    "content-length": String(content.sizeBytes),
    "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(content.name)}`,
    ...(content.sha256 === undefined ? {} : { "x-checksum-sha256": content.sha256 }),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
}

/** 图片二进制响应：类型/长度/no-store/nosniff；有摘要时附校验头。 */
export function image(content: ImageContent): Response {
  return new Response(content.stream as unknown as BodyInit, {
    status: 200,
    headers: imageHeaders(content),
  });
}

/**
 * 需要稳定 `Content-Length` 的图片响应：先把流读成有界字节再写出。
 * Bun 对较大的流式响应会改用 chunked，无法保留 `Content-Length`；图片上限 8 MiB，
 * 一次请求的内存缓冲与 client 侧同量级，UI BFF 仍从本响应流式转发。
 */
export async function previewImage(content: ImageContent): Promise<Response> {
  const bytes = new Uint8Array(await new Response(content.stream).arrayBuffer());
  if (bytes.byteLength !== content.sizeBytes) {
    throw new ClientObservabilityInvalidError("图片字节数与 Content-Length 不一致");
  }
  return new Response(bytes, { status: 200, headers: imageHeaders(content) });
}

export function noContent(): Response {
  return new Response(null, { status: 204 });
}

export function markdown(text: string, headers: Record<string, string> = {}): Response {
  return new Response(text, {
    status: 200,
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      ...headers,
    },
  });
}

export function notModified(): Response {
  return new Response(null, { status: 304 });
}

function restCode(error: AppError): string {
  if (error instanceof ClientObservabilityHttpError) return error.clientCode;
  return error.code === "database_unavailable" ? "service_unavailable" : error.code;
}

/** 执行面错误码与产品面不同：数据库不可用仍按 `service_unavailable`，其余原样。 */

const STATUS_BY_CODE: Record<AppError["code"], number> = {
  validation_error: 400,
  not_found: 404,
  name_conflict: 409,
  revision_conflict: 409,
  referenced: 409,
  binding_conflict: 409,
  workspace_conflict: 409,
  file_conflict: 409,
  draft_expired: 410,
  payload_too_large: 413,
  unsupported_media_type: 415,
  unsupported_file: 415,
  skill_md_too_large: 422,
  precondition_required: 428,
  task_not_found: 404,
  package_not_found: 404,
  package_unavailable: 500,
  unsupported_protocol: 400,
  unauthorized: 401,
  run_not_found: 404,
  client_unsupported: 409,
  input_not_found: 404,
  session_log_missing: 409,
  invalid_state: 409,
  invalid_archive: 400,
  unsupported_node_type: 400,
  database_unavailable: 503,
  client_observability_unavailable: 504,
  client_observability_unauthorized: 502,
  client_observability_invalid: 502,
  client_observability_http: 502,
  session_not_linked: 404,
};

function statusFor(error: AppError): number {
  if (error instanceof ClientObservabilityHttpError) return error.status;
  return STATUS_BY_CODE[error.code];
}

/** AppError 也会被映射成 4xx；不记录会让服务端内部故障看起来像客户端参数错误。 */
function logAppError(error: AppError, status: number, requestId?: string): void {
  const entry: Record<string, unknown> = {
    code: restCode(error),
    status,
    message: error.message,
  };
  if (requestId !== undefined) entry.requestId = requestId;
  console.error("[http] app_error", entry);
}

export function errorResponse(error: unknown, requestId?: string): Response {
  if (error instanceof AppError) {
    const status = statusFor(error);
    logAppError(error, status, requestId);
    const payload: Record<string, unknown> = {
      code: restCode(error),
      message: error.message,
    };
    if (error.details !== undefined) payload.details = error.details;
    if (requestId !== undefined) payload.requestId = requestId;
    return json({ error: payload }, status);
  }
  console.error(error);
  const payload: Record<string, unknown> = {
    code: "internal",
    message: "服务器内部错误",
  };
  if (requestId !== undefined) payload.requestId = requestId;
  return json({ error: payload }, 500);
}
