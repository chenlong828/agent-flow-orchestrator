import {
  ensureBoolean,
  ensureEnum,
  ensureText,
  ValidationError,
} from "../../core/kernel/index.ts";
import { ensureTimerConfig } from "./recurrence.ts";
import type { CreateTrigger, TimerConfig, TriggerType, UpdateTrigger } from "./types.ts";

function ensureObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(field, "必须是对象");
  }
  return value as Record<string, unknown>;
}

function ensureTriggerName(value: unknown): string {
  return ensureText(value, "name", 80);
}

function ensureTriggerType(value: unknown): TriggerType {
  return ensureEnum(value, "type", ["timer"] as const);
}

export function normalizeTriggerCreate(input: CreateTrigger): {
  name: string;
  type: TriggerType;
  config: TimerConfig;
  enabled: boolean | undefined;
} {
  const body = ensureObject(input, "body");
  return {
    name: ensureTriggerName(body.name),
    type: ensureTriggerType(body.type),
    config: ensureTimerConfig(body.config),
    enabled: body.enabled === undefined ? undefined : ensureBoolean(body.enabled, "enabled"),
  };
}

export function normalizeTriggerUpdate(input: UpdateTrigger): {
  name: string | undefined;
  config: TimerConfig | undefined;
} {
  const body = ensureObject(input, "body");
  const name = body.name === undefined ? undefined : ensureTriggerName(body.name);
  const config = body.config === undefined ? undefined : ensureTimerConfig(body.config);
  if (name === undefined && config === undefined) {
    throw new ValidationError("body", "至少更新 name 或 config 之一");
  }
  return { name, config };
}
