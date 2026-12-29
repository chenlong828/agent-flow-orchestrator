/** 规范化后的任务用量：缺失/非法分量按 0 落库，total 缺失时由已有分量求和补齐。 */
export type NormalizedTaskUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
};

function tokenOf(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

/**
 * 解析结果 usage：只认五个 token 字段，忽略未知字段与非法值（负数/小数/非数字）；
 * 至少含一个有效 token 字段才视为已采集，否则返回 null（不写库）。
 */
export function normalizeTaskUsage(value: unknown): NormalizedTaskUsage | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const input = tokenOf(record.inputTokens);
  const output = tokenOf(record.outputTokens);
  const cacheRead = tokenOf(record.cacheReadTokens);
  const cacheWrite = tokenOf(record.cacheWriteTokens);
  const total = tokenOf(record.totalTokens);
  if (input === null && output === null && cacheRead === null && cacheWrite === null && total === null) {
    return null;
  }
  const inputTokens = input ?? 0;
  const outputTokens = output ?? 0;
  const cacheReadTokens = cacheRead ?? 0;
  const cacheWriteTokens = cacheWrite ?? 0;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: total ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  };
}
