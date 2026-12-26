import { ValidationError } from "../../core/kernel/index.ts";

export type MacroContext = {
  time: Date;
  timezone: string;
  workspacePath: string;
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 只替换白名单宏；其他 `{{...}}` 原样保留。 */
export function renderIntentTemplate(template: string, context: MacroContext): string {
  const zoned = Temporal.Instant.fromEpochMilliseconds(context.time.getTime())
    .toZonedDateTimeISO(context.timezone);
  const date = `${zoned.year}-${pad2(zoned.month)}-${pad2(zoned.day)}`;
  const time = `${pad2(zoned.hour)}:${pad2(zoned.minute)}:${pad2(zoned.second)}`;
  const replacements: Record<string, string> = {
    date,
    time,
    datetime: `${date}T${time}${zoned.offset}`,
    workspacePath: context.workspacePath,
  };
  return template.replace(
    /\{\{(date|time|datetime|workspacePath)\}\}/g,
    (token: string, name: string) => replacements[name] ?? token,
  );
}

export function parseMacroTime(value: unknown, fallback: Date): Date {
  if (value === undefined) return fallback;
  if (typeof value !== "string") {
    throw new ValidationError("macroTime", "必须是 RFC 3339 时间字符串");
  }
  try {
    return new Date(Temporal.Instant.from(value).epochMilliseconds);
  } catch {
    throw new ValidationError("macroTime", "必须是 RFC 3339 时间字符串");
  }
}
