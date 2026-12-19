import { ValidationError } from "../../core/kernel/index.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ensureWorkspaceId(value: unknown): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new ValidationError("workspaceId", "必须是 UUID");
  }
  return value;
}

export function ensureWorkspaceName(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("name", "必须是字符串");
  const name = value.trim();
  if (name.length === 0) throw new ValidationError("name", "不能为空");
  if (name.length > 80) throw new ValidationError("name", "长度不能超过 80");
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new ValidationError("name", "不能包含控制字符");
  }
  return name;
}

/** 绝对、规范化的 POSIX 路径；不检查文件系统存在性。 */
export function ensureWorkspacePath(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("path", "必须是字符串");
  if (value.length === 0 || value.length > 1024) {
    throw new ValidationError("path", "长度必须是 1–1024");
  }
  if (!value.startsWith("/")) {
    throw new ValidationError("path", "必须是 POSIX 绝对路径");
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new ValidationError("path", "不能包含控制字符");
  }
  if (value === "/") return value;
  if (value.endsWith("/")) {
    throw new ValidationError("path", "不能以斜杠结尾");
  }
  for (const segment of value.split("/").slice(1)) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new ValidationError("path", "必须是规范化的绝对路径");
    }
  }
  return value;
}
