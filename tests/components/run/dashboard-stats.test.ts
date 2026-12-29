import { describe, expect, test } from "bun:test";
import { durationStatsOf } from "../../../src/components/run/stats.ts";

describe("Dashboard DurationStats 纯函数", () => {
  test("TC-STA-020 nearest-rank p50/p90、均值四舍五入与空样本 null", () => {
    expect(durationStatsOf([])).toEqual({ avg: null, p50: null, p90: null, samples: 0 });
    expect(durationStatsOf([5])).toEqual({ avg: 5, p50: 5, p90: 5, samples: 1 });
    expect(durationStatsOf([30, 10, 20, 40])).toEqual({
      avg: 25,
      p50: 20,
      p90: 40,
      samples: 4,
    });
    expect(durationStatsOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual({
      avg: 6,
      p50: 5,
      p90: 9,
      samples: 10,
    });
    expect(durationStatsOf([100, 200])).toEqual({ avg: 150, p50: 100, p90: 200, samples: 2 });
    expect(durationStatsOf([0, 0, 1])).toEqual({ avg: 0, p50: 0, p90: 1, samples: 3 });
  });
});
