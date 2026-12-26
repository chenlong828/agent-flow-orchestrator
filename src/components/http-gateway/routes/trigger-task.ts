import { NotFoundError } from "../../../core/kernel/index.ts";
import type { CreateTriggerTask, PredefinedTaskService } from "../../predefined-task/index.ts";
import { TRIGGER_TASK_CREATE_FIELDS, TRIGGER_TASK_EXECUTE_FIELDS } from "../fields.ts";
import { pagePayload } from "../queries.ts";
import { json, noContent } from "../respond.ts";
import {
  actorFrom,
  assertUuid,
  parseIfMatch,
  parsePageQuery,
  readOptionalJsonObject,
} from "../validation.ts";
import { createWithLocation, setEnabledWithRevision } from "./schedule-write.ts";
import { requirePredefinedTaskService } from "./service-guard.ts";
import type { RouteContext } from "./types.ts";

/** 触发器内的任务绑定：/triggers/{id}/tasks。 */
export async function handleTriggerTasks(ctx: RouteContext): Promise<Response> {
  const service = requirePredefinedTaskService(ctx);
  const { request, url, path, segments, deps } = ctx;
  const triggerId = assertUuid(segments[1], "id");
  const actor = actorFrom(request, deps.actor);
  if (request.method === "GET") {
    return json(
      pagePayload(
        await service.listTriggerTasks({ triggerId, page: parsePageQuery(url) }),
      ),
    );
  }
  if (request.method === "POST") {
    return createWithLocation(
      request,
      TRIGGER_TASK_CREATE_FIELDS,
      "/api/v1/trigger-tasks",
      actor,
      (body, inputActor) =>
        service.createTriggerTask(
          triggerId,
          body as unknown as CreateTriggerTask,
          inputActor,
        ),
    );
  }
  throw new NotFoundError("路径", path);
}

function requireService(ctx: RouteContext): PredefinedTaskService {
  return requirePredefinedTaskService(ctx);
}

/** 触发器任务绑定：启用、删除、手动执行与执行记录（API-84–API-87）。 */
export async function handleTriggerTask(ctx: RouteContext): Promise<Response> {
  const service = requireService(ctx);
  const { request, url, path, segments, deps } = ctx;
  const id = assertUuid(segments[1], "id");
  if (segments.length === 2 && request.method === "DELETE") {
    await service.deleteTriggerTask(id, parseIfMatch(request));
    return noContent();
  }
  if (segments.length === 3 && segments[2] === "enabled" && request.method === "PATCH") {
    const actor = actorFrom(request, deps.actor);
    return setEnabledWithRevision(request, (revision, enabled) =>
      service.setTriggerTaskEnabled(id, revision, enabled, actor));
  }
  if (segments.length === 3 && segments[2] === "execute" && request.method === "POST") {
    const body = await readOptionalJsonObject(request, TRIGGER_TASK_EXECUTE_FIELDS);
    const result = await service.executeTriggerTask(
      id,
      { macroTime: body.macroTime as string | undefined },
      actorFrom(request, deps.actor),
    );
    return json(result, 201, { Location: `/api/v1/runs/${result.runId}` });
  }
  if (segments.length === 3 && segments[2] === "executions" && request.method === "GET") {
    const page = await service.listTriggerExecutions({
      triggerTaskId: id,
      page: parsePageQuery(url),
    });
    return json(pagePayload(page));
  }
  throw new NotFoundError("路径", path);
}
