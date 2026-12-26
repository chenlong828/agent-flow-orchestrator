import {
  ensureBoolean,
  ensureText,
  ValidationError,
} from "../../core/kernel/index.ts";
import type {
  CreatePredefinedTask,
  CreateTriggerTask,
  TriggerExecutionError,
  UpdatePredefinedTask,
} from "./types.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_INTENT_BYTES = 262144;

function ensureObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(field, "必须是对象");
  }
  return value as Record<string, unknown>;
}

function ensureUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new ValidationError(field, "必须是 UUID");
  }
  return value;
}

function ensureTaskName(value: unknown): string {
  return ensureText(value, "name", 80);
}

/** 绝对、规范化的 POSIX 路径；不检查文件系统存在性。 */
function ensureWorkspacePath(value: unknown): string {
  const invalid =
    typeof value !== "string"
    || value.length === 0
    || value.length > 1024
    || !value.startsWith("/")
    || /[\u0000-\u001f\u007f]/.test(value)
    || (value !== "/" && value.endsWith("/"))
    || value
      .split("/")
      .some((segment, index) => index > 0 && (segment === "" || segment === "." || segment === ".."));
  if (invalid) throw new ValidationError("workspacePath", "必须是规范化的 POSIX 绝对路径");
  return value as string;
}

function ensureIntentTemplate(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("intentTemplate", "必须是字符串");
  }
  if (value.trim() === "") {
    throw new ValidationError("intentTemplate", "不能为空");
  }
  if (new TextEncoder().encode(value).byteLength > MAX_INTENT_BYTES) {
    throw new ValidationError("intentTemplate", `不能超过 ${MAX_INTENT_BYTES} 字节`);
  }
  return value;
}

export function normalizeCreatePredefinedTask(input: CreatePredefinedTask): {
  name: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
} {
  const body = ensureObject(input, "body");
  return {
    name: ensureTaskName(body.name),
    workflowId: ensureUuid(body.workflowId, "workflowId"),
    harnessId: ensureUuid(body.harnessId, "harnessId"),
    workspacePath: ensureWorkspacePath(body.workspacePath),
    intentTemplate: ensureIntentTemplate(body.intentTemplate),
  };
}

export function normalizeUpdatePredefinedTask(input: UpdatePredefinedTask): UpdatePredefinedTask {
  const body = ensureObject(input, "body");
  const normalized: UpdatePredefinedTask = {
    ...(body.name === undefined ? {} : { name: ensureTaskName(body.name) }),
    ...(body.workflowId === undefined
      ? {}
      : { workflowId: ensureUuid(body.workflowId, "workflowId") }),
    ...(body.harnessId === undefined
      ? {}
      : { harnessId: ensureUuid(body.harnessId, "harnessId") }),
    ...(body.workspacePath === undefined
      ? {}
      : { workspacePath: ensureWorkspacePath(body.workspacePath) }),
    ...(body.intentTemplate === undefined
      ? {}
      : { intentTemplate: ensureIntentTemplate(body.intentTemplate) }),
  };
  if (Object.keys(normalized).length === 0) {
    throw new ValidationError("body", "至少更新一个字段");
  }
  return normalized;
}

export function normalizeCreateTriggerTask(input: CreateTriggerTask): {
  predefinedTaskId: string;
  enabled: boolean | undefined;
} {
  const body = ensureObject(input, "body");
  return {
    predefinedTaskId: ensureUuid(body.predefinedTaskId, "predefinedTaskId"),
    enabled: body.enabled === undefined ? undefined : ensureBoolean(body.enabled, "enabled"),
  };
}

export function executionErrorOf(error: unknown): TriggerExecutionError {
  if (error instanceof Error) {
    const candidate = error as Error & { code?: unknown };
    if (typeof candidate.code === "string" && candidate.code !== "") {
      return { code: candidate.code, message: candidate.message };
    }
    return { code: "internal", message: candidate.message };
  }
  return { code: "internal", message: "启动运行失败" };
}
