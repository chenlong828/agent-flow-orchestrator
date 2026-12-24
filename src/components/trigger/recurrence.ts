import { ValidationError } from "../../core/kernel/index.ts";
import type { DayOfWeek, TimerConfig, TimerRecurrence } from "./types.ts";

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(field, "必须是对象");
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new ValidationError(field, `未知字段 ${key}`);
  }
}

function ensureTimezone(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(field, "必须是非空的 IANA 时区名");
  }
  try {
    Temporal.Now.zonedDateTimeISO(value);
  } catch {
    throw new ValidationError(field, "必须是有效的 IANA 时区名");
  }
  return value;
}

function ensureTime(value: unknown, field: string): string {
  if (typeof value !== "string" || !TIME_PATTERN.test(value)) {
    throw new ValidationError(field, "必须是 HH:mm 格式的 24 小时时刻");
  }
  return value;
}

function ensureDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) {
    throw new ValidationError(field, "必须是 YYYY-MM-DD 日期");
  }
  try {
    Temporal.PlainDate.from(value);
  } catch {
    throw new ValidationError(field, "不是有效日期");
  }
  return value;
}

function ensureWeekdays(value: unknown, field: string): DayOfWeek[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError(field, "必须是非空星期数组");
  }
  const seen = new Set<number>();
  const weekdays: DayOfWeek[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1 || item > 7) {
      throw new ValidationError(field, "每个星期必须是 1–7 的整数");
    }
    if (seen.has(item)) throw new ValidationError(field, "星期不能重复");
    seen.add(item);
    weekdays.push(item as DayOfWeek);
  }
  return weekdays;
}

function normalizeRecurrence(value: unknown): TimerRecurrence {
  const field = "config.recurrence";
  const record = asRecord(value, field);
  if (typeof record.kind !== "string") {
    throw new ValidationError(`${field}.kind`, "必须是 once / daily / weekly / biweekly / monthly");
  }
  switch (record.kind) {
    case "once":
      rejectUnknownKeys(record, ["kind", "date", "time"], field);
      return {
        kind: "once",
        date: ensureDate(record.date, `${field}.date`),
        time: ensureTime(record.time, `${field}.time`),
      };
    case "daily":
      rejectUnknownKeys(record, ["kind", "time"], field);
      return { kind: "daily", time: ensureTime(record.time, `${field}.time`) };
    case "weekly":
      rejectUnknownKeys(record, ["kind", "weekdays", "time"], field);
      return {
        kind: "weekly",
        weekdays: ensureWeekdays(record.weekdays, `${field}.weekdays`),
        time: ensureTime(record.time, `${field}.time`),
      };
    case "biweekly":
      rejectUnknownKeys(record, ["kind", "weekdays", "time", "anchorDate"], field);
      return {
        kind: "biweekly",
        weekdays: ensureWeekdays(record.weekdays, `${field}.weekdays`),
        time: ensureTime(record.time, `${field}.time`),
        anchorDate: ensureDate(record.anchorDate, `${field}.anchorDate`),
      };
    case "monthly": {
      rejectUnknownKeys(record, ["kind", "dayOfMonth", "time"], field);
      const dayOfMonth = record.dayOfMonth;
      if (
        typeof dayOfMonth !== "number"
        || !Number.isInteger(dayOfMonth)
        || dayOfMonth < 1
        || dayOfMonth > 31
      ) {
        throw new ValidationError(`${field}.dayOfMonth`, "必须是 1–31 的整数");
      }
      return {
        kind: "monthly",
        dayOfMonth,
        time: ensureTime(record.time, `${field}.time`),
      };
    }
    default:
      throw new ValidationError(
        `${field}.kind`,
        "必须是 once / daily / weekly / biweekly / monthly",
      );
  }
}

/** 校验并规范化定时触发器配置；未知字段拒绝。 */
export function ensureTimerConfig(value: unknown): TimerConfig {
  const config = asRecord(value, "config");
  rejectUnknownKeys(config, ["timezone", "recurrence"], "config");
  return {
    timezone: ensureTimezone(config.timezone, "config.timezone"),
    recurrence: normalizeRecurrence(config.recurrence),
  };
}

type TimeParts = { hour: number; minute: number };

function timeParts(time: string): TimeParts {
  const match = TIME_PATTERN.exec(time);
  if (match === null) throw new ValidationError("config.recurrence.time", "必须是 HH:mm 格式");
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function atInstant(date: Temporal.PlainDate, time: TimeParts, timezone: string): Temporal.Instant {
  return date
    .toPlainDateTime({
      hour: time.hour,
      minute: time.minute,
      second: 0,
      millisecond: 0,
      microsecond: 0,
      nanosecond: 0,
    })
    .toZonedDateTime(timezone)
    .toInstant();
}

function after(
  candidate: Temporal.Instant,
  afterInstant: Temporal.Instant,
): Temporal.Instant | null {
  return Temporal.Instant.compare(candidate, afterInstant) > 0 ? candidate : null;
}

function nextDaily(
  today: Temporal.PlainDate,
  time: TimeParts,
  timezone: string,
  afterInstant: Temporal.Instant,
): Temporal.Instant | null {
  const todayCandidate = atInstant(today, time, timezone);
  if (Temporal.Instant.compare(todayCandidate, afterInstant) > 0) return todayCandidate;
  return atInstant(today.add({ days: 1 }), time, timezone);
}

function nextWeekly(
  today: Temporal.PlainDate,
  recurrence: TimerRecurrence & { kind: "weekly" },
  time: TimeParts,
  timezone: string,
  afterInstant: Temporal.Instant,
): Temporal.Instant | null {
  for (let offset = 0; offset < 8; offset += 1) {
    const date = today.add({ days: offset });
    if (!recurrence.weekdays.some((day) => day === date.dayOfWeek)) continue;
    const candidate = after(atInstant(date, time, timezone), afterInstant);
    if (candidate !== null) return candidate;
  }
  return null;
}

function weekStart(date: Temporal.PlainDate): Temporal.PlainDate {
  return date.subtract({ days: date.dayOfWeek - 1 });
}

function nextBiweekly(
  today: Temporal.PlainDate,
  recurrence: TimerRecurrence & { kind: "biweekly" },
  time: TimeParts,
  timezone: string,
  afterInstant: Temporal.Instant,
): Temporal.Instant | null {
  const anchor = Temporal.PlainDate.from(recurrence.anchorDate);
  const anchorWeek = weekStart(anchor);
  const start = Temporal.PlainDate.compare(today, anchor) >= 0 ? today : anchor;
  for (let offset = 0; offset < 15; offset += 1) {
    const date = start.add({ days: offset });
    if (Temporal.PlainDate.compare(date, anchor) < 0) continue;
    if (!recurrence.weekdays.some((day) => day === date.dayOfWeek)) continue;
    const weekDifference = weekStart(date)
      .since(anchorWeek, { largestUnit: "days" })
      .days;
    if (weekDifference % 14 !== 0) continue;
    const candidate = after(atInstant(date, time, timezone), afterInstant);
    if (candidate !== null) return candidate;
  }
  return null;
}

function nextMonthly(
  today: Temporal.PlainDate,
  recurrence: TimerRecurrence & { kind: "monthly" },
  time: TimeParts,
  timezone: string,
  afterInstant: Temporal.Instant,
): Temporal.Instant | null {
  let month = Temporal.PlainDate.from({ year: today.year, month: today.month, day: 1 });
  for (let offset = 0; offset < 12; offset += 1) {
    if (recurrence.dayOfMonth <= month.daysInMonth) {
      const date = Temporal.PlainDate.from({
        year: month.year,
        month: month.month,
        day: recurrence.dayOfMonth,
      });
      const candidate = after(atInstant(date, time, timezone), afterInstant);
      if (candidate !== null) return candidate;
    }
    month = month.add({ months: 1 });
  }
  return null;
}

/**
 * 严格晚于 after 的下一次触发时刻；一次性触发已过期返回 null。
 * 日期时间按触发器的 IANA 时区本地时刻解释；每月不存在的日期跳过。
 */
export function nextTriggerAt(config: TimerConfig, afterDate: Date): Date | null {
  const recurrence = config.recurrence;
  const time = timeParts(recurrence.time);
  const afterInstant = Temporal.Instant.fromEpochMilliseconds(afterDate.getTime());
  const today = afterInstant.toZonedDateTimeISO(config.timezone).toPlainDate();

  let candidate: Temporal.Instant | null;
  switch (recurrence.kind) {
    case "once": {
      const date = Temporal.PlainDate.from(recurrence.date);
      candidate = after(atInstant(date, time, config.timezone), afterInstant);
      break;
    }
    case "daily":
      candidate = nextDaily(today, time, config.timezone, afterInstant);
      break;
    case "weekly":
      candidate = nextWeekly(today, recurrence, time, config.timezone, afterInstant);
      break;
    case "biweekly":
      candidate = nextBiweekly(today, recurrence, time, config.timezone, afterInstant);
      break;
    case "monthly":
      candidate = nextMonthly(today, recurrence, time, config.timezone, afterInstant);
      break;
  }
  return candidate === null ? null : new Date(candidate.epochMilliseconds);
}
