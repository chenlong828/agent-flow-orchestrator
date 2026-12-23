import { NotFoundError, ValidationError } from "../../../core/kernel/index.ts";
import type { RunFileRoot, RunService } from "../../run/index.ts";
import { previewImage } from "../respond.ts";
import { queryValue } from "../validation.ts";
import type { RouteContext } from "./types.ts";

export function runRoot(value: string | undefined): RunFileRoot {
  if (value === undefined || value === "") return "task-space";
  if (value === "task-space" || value === "workspace") return value;
  throw new ValidationError("root", "必须是 task-space 或 workspace");
}

/** `API-69`：返回运行根内图片原始字节；读取与能力检查由 run 服务完成。 */
export async function runFileRaw(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const path = queryValue(ctx.url, "path");
  if (path === undefined || path === "") throw new ValidationError("path", "不能为空");
  const raw = await runService.readFileRaw({
    runId,
    root: runRoot(queryValue(ctx.url, "root")),
    path,
  });
  return await previewImage(raw);
}
