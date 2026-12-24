import { handleScheduleResource } from "./schedule-resource.ts";
import type { RouteContext } from "./types.ts";

/** 计划任务：/scheduled-tasks 与 /scheduled-tasks/{id}（API-77–API-84）。 */
export function handleScheduledTask(ctx: RouteContext): Promise<Response> {
  return handleScheduleResource(ctx, "scheduled-task");
}
