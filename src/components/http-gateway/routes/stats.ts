import { NotFoundError, ValidationError } from "../../../core/kernel/index.ts";
import type { DashboardRange, DashboardStatsQuery } from "../../run/index.ts";
import { json } from "../respond.ts";
import { assertUuid, queryValue } from "../validation.ts";
import type { RouteContext } from "./types.ts";

const DASHBOARD_RANGES = ["24h", "7d", "30d", "all"] as const;

function parseRange(url: URL): DashboardRange {
  const raw = queryValue(url, "range");
  if (raw === undefined) return "7d";
  if (!(DASHBOARD_RANGES as readonly string[]).includes(raw)) {
    throw new ValidationError("range", "必须是 24h / 7d / 30d / all 之一");
  }
  return raw as DashboardRange;
}

function parseIdFilter(url: URL, field: "workflowId" | "harnessId"): string | null {
  const raw = queryValue(url, field);
  if (raw === undefined || raw === "") return null;
  return assertUuid(raw, field);
}

/** GET /api/v1/stats/dashboard（API-90）：只读聚合统计，非 GET 按网关约定返回 404。 */
export async function handleStats(ctx: RouteContext): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  if (ctx.segments.length !== 2 || ctx.segments[1] !== "dashboard") {
    throw new NotFoundError("路径", ctx.path);
  }
  const runService = ctx.deps.runService;
  if (runService === undefined) throw new ValidationError("path", "运行编排未装配");
  const query: DashboardStatsQuery = {
    range: parseRange(ctx.url),
    workflowId: parseIdFilter(ctx.url, "workflowId"),
    harnessId: parseIdFilter(ctx.url, "harnessId"),
  };
  return json(await runService.getDashboardStats(query));
}
