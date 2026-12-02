import { ensureText, ValidationError } from "../../core/kernel/index.ts";
import type { CreateExpert, UpdateExpertAggregate } from "./types.ts";

export type NormalizedWrite = {
  name: string;
  color: string;
  role: string;
  duty: string;
  persona: string[];
};

export type NormalizedPatch = {
  name?: string;
  color?: string;
  role?: string;
  duty?: string;
  persona?: string[];
  skillIds?: string[];
};

const COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

function ensureOptionalText(value: unknown, field: string): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new ValidationError(field, "必须是字符串");
  return value;
}

function ensureColor(value: unknown): string {
  if (typeof value !== "string" || !COLOR_PATTERN.test(value)) {
    throw new ValidationError("color", "必须是 #RRGGBB 格式");
  }
  return value;
}

function ensureStringList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ValidationError(field, "必须是字符串数组");
  return value.map((item) => {
    if (typeof item !== "string") throw new ValidationError(field, "必须是字符串数组");
    const trimmed = item.trim();
    if (trimmed.length === 0) throw new ValidationError(field, "元素不能为空");
    return trimmed;
  });
}

export function normalizeWrite(input: CreateExpert): NormalizedWrite {
  if (input === null || typeof input !== "object") {
    throw new ValidationError("body", "必须是对象");
  }
  return {
    name: ensureText(input.name, "name", 80),
    color: ensureColor(input.color),
    role: ensureText(input.role, "role", 200),
    duty: ensureOptionalText(input.duty, "duty"),
    persona: ensureStringList(input.persona, "persona"),
  };
}

export function enabledFrom(input: CreateExpert): boolean {
  if (input.enabled === undefined) return true;
  if (typeof input.enabled !== "boolean") {
    throw new ValidationError("enabled", "必须是布尔值");
  }
  return input.enabled;
}

export function normalizeIds(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new ValidationError(field, "必须是字符串数组");
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new ValidationError(field, "必须是字符串数组");
    }
    const id = item.trim();
    if (seen.has(id)) throw new ValidationError(field, `目标 ${id} 重复`);
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function applyTextPatch(patch: NormalizedPatch, input: UpdateExpertAggregate): void {
  if (input.name !== undefined) patch.name = ensureText(input.name, "name", 80);
  if (input.color !== undefined) patch.color = ensureColor(input.color);
  if (input.role !== undefined) patch.role = ensureText(input.role, "role", 200);
  if (input.duty !== undefined) patch.duty = ensureOptionalText(input.duty, "duty");
}

function applyListPatch(patch: NormalizedPatch, input: UpdateExpertAggregate): void {
  if (input.persona !== undefined) patch.persona = ensureStringList(input.persona, "persona");
  if (input.skillIds !== undefined) patch.skillIds = normalizeIds(input.skillIds, "skillIds");
}

export function normalizePatch(input: UpdateExpertAggregate): NormalizedPatch {
  if (input === null || typeof input !== "object") {
    throw new ValidationError("body", "必须是对象");
  }
  const patch: NormalizedPatch = {};
  applyTextPatch(patch, input);
  applyListPatch(patch, input);
  if (Object.keys(patch).length === 0) {
    throw new ValidationError("body", "至少提供一个字段");
  }
  return patch;
}
