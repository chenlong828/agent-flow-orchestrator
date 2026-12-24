import { describe, expect, test } from "bun:test";
import {
  ensureTimerConfig,
  nextTriggerAt,
} from "../../../src/components/trigger/recurrence.ts";
import type { TimerConfig } from "../../../src/components/trigger/index.ts";

const base = new Date("2026-02-01T00:00:00.000Z"); // 2026-02-01 08:00 Asia/Shanghai (周日)

function config(recurrence: unknown, timezone = "Asia/Shanghai"): TimerConfig {
  return ensureTimerConfig({ timezone, recurrence });
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

describe("定时触发器周期", () => {
  test("一次性、每天、每周、每两周、每月都按本地时区计算下一次", () => {
    expect(iso(nextTriggerAt(config({ kind: "once", date: "2026-02-02", time: "09:00" }), base)))
      .toBe("2026-02-02T01:00:00.000Z");
    expect(iso(nextTriggerAt(config({ kind: "daily", time: "09:00" }), base)))
      .toBe("2026-02-01T01:00:00.000Z");
    expect(iso(nextTriggerAt(
      config({ kind: "weekly", weekdays: [1], time: "08:30" }),
      base,
    ))).toBe("2026-02-02T00:30:00.000Z");
    expect(iso(nextTriggerAt(
      config({
        kind: "biweekly",
        weekdays: [1],
        time: "08:00",
        anchorDate: "2026-01-19",
      }),
      base,
    ))).toBe("2026-02-02T00:00:00.000Z");
    expect(iso(nextTriggerAt(config({ kind: "monthly", dayOfMonth: 31, time: "09:00" }), base)))
      .toBe("2026-03-31T01:00:00.000Z");
  });

  test("当天时刻已过则取下一个周期；一次性过期返回 null", () => {
    const after = new Date("2026-02-01T01:00:00.000Z"); // 本地 09:00
    expect(iso(nextTriggerAt(config({ kind: "daily", time: "09:00" }), after)))
      .toBe("2026-02-02T01:00:00.000Z");
    expect(iso(nextTriggerAt(
      config({ kind: "weekly", weekdays: [7], time: "08:00" }),
      base,
    ))).toBe("2026-02-08T00:00:00.000Z");
    expect(nextTriggerAt(config({ kind: "once", date: "2026-01-31", time: "09:00" }), base))
      .toBeNull();
  });

  test("每月指定日期不存在时跳过该月", () => {
    const after = new Date("2026-01-31T02:00:00.000Z"); // 本地 2026-01-31 10:00
    expect(iso(nextTriggerAt(config({ kind: "monthly", dayOfMonth: 31, time: "09:00" }), after)))
      .toBe("2026-03-31T01:00:00.000Z");
  });

  test("时区随配置变化；UTC 与本地时区的同一天可能不同", () => {
    const utc = config({ kind: "daily", time: "09:00" }, "UTC");
    expect(iso(nextTriggerAt(utc, base))).toBe("2026-02-01T09:00:00.000Z");
    expect(() => config({ kind: "daily", time: "09:00" }, "No/Such")).toThrow();
  });

  test("非法周期配置被拒绝", () => {
    expect(() => config({ kind: "daily", time: "24:00" })).toThrow();
    expect(() => config({ kind: "weekly", weekdays: [], time: "09:00" })).toThrow();
    expect(() => config({ kind: "weekly", weekdays: [1, 1], time: "09:00" })).toThrow();
    expect(() => config({ kind: "monthly", dayOfMonth: 32, time: "09:00" })).toThrow();
    expect(() => config({ kind: "once", date: "2026-02-30", time: "09:00" })).toThrow();
    expect(() => config({ kind: "daily", time: "09:00", extra: true })).toThrow();
  });
});
