import { ValidationError } from "./errors.ts";

export function ensureClientId(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("clientId", "必须是字符串");
  if (value.trim() === "" || value.trim() !== value || /\s/.test(value)) {
    throw new ValidationError("clientId", "必须是非空、无空白字符的字符串");
  }
  if (value.length > 64) throw new ValidationError("clientId", "长度不能超过 64");
  return value;
}

export function ensureText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") throw new ValidationError(field, "必须是字符串");
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new ValidationError(field, "不能为空");
  if (trimmed.length > maxLength) {
    throw new ValidationError(field, `长度不能超过 ${maxLength}`);
  }
  return trimmed;
}

export function ensureOptionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (value === undefined) return "";
  if (typeof value !== "string") throw new ValidationError(field, "必须是字符串");
  if (value.length > maxLength) throw new ValidationError(field, `长度不能超过 ${maxLength}`);
  return value;
}

export function ensureEnum<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new ValidationError(field, `必须是 ${allowed.join(" / ")} 之一`);
  }
  return value as T;
}

export function ensureBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new ValidationError(field, "必须是布尔值");
  }
  return value;
}

/** 代理主机名或 IP 的通用约束：1–255 字符、无空白/控制字符、不含 URL 敏感分隔符；含 `:` 时必须是 IPv6 裸地址。 */
export const PROXY_HOST_INVALID_REASON =
  "必须是 1–255 个字符的主机名或 IP，且不能含空白、控制字符或 / \\ @ ? # [ ]";

const PROXY_HOST_FORBIDDEN = /[\s\u0000-\u001f\u007f/\\@?#[\]]/;

export function isValidProxyHost(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const length = [...value].length;
  if (length < 1 || length > 255) return false;
  if (PROXY_HOST_FORBIDDEN.test(value)) return false;
  if (value.includes(":")) {
    try {
      const parsed = new URL(`http://[${value}]`);
      return parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]");
    } catch {
      return false;
    }
  }
  return true;
}

/** 代理用户名/口令：1–255 个 UTF-8 字节且不含控制字符（0x00–0x1f、0x7f）。 */
export function isValidProxyCredential(value: string): boolean {
  if (hasProxyControlChars(value)) return false;
  const bytes = proxyCredentialByteLength(value);
  return bytes >= 1 && bytes <= 255;
}

export function hasProxyControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value);
}

export function proxyCredentialByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}
