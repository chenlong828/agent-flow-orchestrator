/**
 * 任务可续跑判定与共享常量（REQ-0115）。
 *
 * 唯一来源：调度器重开资格（store.reopen）与运行层结果路由都引用这里的清单；
 * 新增可续跑外部原因只扩展清单并同步 client/UI/测试，未命中始终默认终止。
 */

/** 续跑提示词上限：trim 后 UTF-8 字节数（与运行层 API 校验一致）。 */
export const MAX_RESUME_PROMPT_BYTES = 16384;

export const RESUMABLE_TIMEOUT_CODES = ["timeout", "prompt_timeout", "idle_timeout"] as const;

export const RESUMABLE_EXTERNAL_ERROR_CODES = [
  "external_gateway_auth_failed",
  "external_upstream_unavailable",
  "external_network_failed",
] as const;

export const RUN_INTERRUPT_KINDS = ["timeout", "external", "manual_pause"] as const;

export type ResumableTimeoutCode = (typeof RESUMABLE_TIMEOUT_CODES)[number];
export type ResumableExternalErrorCode = (typeof RESUMABLE_EXTERNAL_ERROR_CODES)[number];
export type RunInterruptKind = (typeof RUN_INTERRUPT_KINDS)[number];

export type ResumableErrorShape = { class?: string; code?: string } | null | undefined;

/** 超时类可续跑：错误类别为 timeout，或错误码命中超时码清单。 */
export function isResumableTimeoutError(error: ResumableErrorShape): boolean {
  if (error == null) return false;
  if (error.class === "timeout") return true;
  return (
    typeof error.code === "string"
    && (RESUMABLE_TIMEOUT_CODES as readonly string[]).includes(error.code)
  );
}

/** 外部可续跑：稳定类别必须是 runtime，且错误码命中外部码清单。 */
export function isResumableExternalError(error: ResumableErrorShape): boolean {
  if (error == null) return false;
  return (
    error.class === "runtime"
    && typeof error.code === "string"
    && (RESUMABLE_EXTERNAL_ERROR_CODES as readonly string[]).includes(error.code)
  );
}

/** 调度器重开资格使用的错误判定（不含人工暂停的 cancelled + pause_requested_at 分支）。 */
export function isResumableTaskError(error: ResumableErrorShape): boolean {
  return isResumableTimeoutError(error) || isResumableExternalError(error);
}
