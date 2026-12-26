import { ValidationError } from "../../../core/kernel/index.ts";
import type { PredefinedTaskService } from "../../predefined-task/index.ts";
import type { RouteContext } from "./types.ts";

/** 取必需的路由服务，并保留与旧路由一致的未装配错误。 */
export function requireRouteService<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new ValidationError("path", message);
  return value;
}

/** 预定义任务与触发器任务绑定路由共用的服务入口。 */
export function requirePredefinedTaskService(ctx: RouteContext): PredefinedTaskService {
  return requireRouteService(ctx.deps.predefinedTaskService, "预定义任务管理未装配");
}
