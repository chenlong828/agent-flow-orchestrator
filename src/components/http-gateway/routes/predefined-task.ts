import { NotFoundError } from "../../../core/kernel/index.ts";
import type {
  CreatePredefinedTask,
  PredefinedTaskService,
  UpdatePredefinedTask,
} from "../../predefined-task/index.ts";
import {
  PREDEFINED_TASK_CREATE_FIELDS,
  PREDEFINED_TASK_UPDATE_FIELDS,
} from "../fields.ts";
import { pagePayload, parsePredefinedTaskListQuery } from "../queries.ts";
import { json, noContent } from "../respond.ts";
import { actorFrom, assertUuid, parseIfMatch } from "../validation.ts";
import { createWithLocation, updateWithRevision } from "./schedule-write.ts";
import { requirePredefinedTaskService } from "./service-guard.ts";
import type { RouteContext } from "./types.ts";

function requireTaskService(ctx: RouteContext): PredefinedTaskService {
  return requirePredefinedTaskService(ctx);
}

/** 预定义任务：/predefined-tasks 与 /predefined-tasks/{id}（API-77–API-81）。 */
export async function handlePredefinedTask(ctx: RouteContext): Promise<Response> {
  const service = requireTaskService(ctx);
  const { request, url, path, segments, deps } = ctx;
  const actor = actorFrom(request, deps.actor);
  if (segments.length === 1) {
    if (request.method === "GET") {
      return json(pagePayload(await service.listPredefinedTasks(parsePredefinedTaskListQuery(url))));
    }
    if (request.method === "POST") {
      return createWithLocation(
        request,
        PREDEFINED_TASK_CREATE_FIELDS,
        "/api/v1/predefined-tasks",
        actor,
        (body, inputActor) =>
          service.createPredefinedTask(body as unknown as CreatePredefinedTask, inputActor),
      );
    }
    throw new NotFoundError("路径", path);
  }

  const id = assertUuid(segments[1], "id");
  if (segments.length === 2) {
    if (request.method === "GET") return json(await service.getPredefinedTask(id));
    if (request.method === "PATCH") {
      return updateWithRevision(request, PREDEFINED_TASK_UPDATE_FIELDS, (revision, body) =>
        service.updatePredefinedTask(
          id,
          revision,
          body as unknown as UpdatePredefinedTask,
          actor,
        ));
    }
    if (request.method === "DELETE") {
      await service.deletePredefinedTask(id, parseIfMatch(request));
      return noContent();
    }
    throw new NotFoundError("路径", path);
  }
  throw new NotFoundError("路径", path);
}
