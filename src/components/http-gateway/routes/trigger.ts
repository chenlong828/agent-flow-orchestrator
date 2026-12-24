import { handleScheduleResource } from "./schedule-resource.ts";
import type { RouteContext } from "./types.ts";

/** 定时触发器：/triggers 与 /triggers/{id}（API-71–API-76）。 */
export function handleTrigger(ctx: RouteContext): Promise<Response> {
  return handleScheduleResource(ctx, "trigger");
}
