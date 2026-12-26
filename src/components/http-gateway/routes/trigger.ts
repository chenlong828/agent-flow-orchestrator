import { NotFoundError } from "../../../core/kernel/index.ts";
import type {
  CreateTrigger,
  TriggerService,
  UpdateTrigger,
} from "../../trigger/index.ts";
import { TRIGGER_CREATE_FIELDS, TRIGGER_UPDATE_FIELDS } from "../fields.ts";
import { pagePayload, parseTriggerListQuery } from "../queries.ts";
import { json, noContent } from "../respond.ts";
import { actorFrom, assertUuid, parseIfMatch } from "../validation.ts";
import {
  createWithLocation,
  setEnabledWithRevision,
  updateWithRevision,
} from "./schedule-write.ts";
import { requireRouteService } from "./service-guard.ts";
import { handleTriggerTasks } from "./trigger-task.ts";
import type { RouteContext } from "./types.ts";

function requireTrigger(ctx: RouteContext): TriggerService {
  return requireRouteService(ctx.deps.triggerService, "触发器管理未装配");
}

/** 定时触发器：/triggers 与 /triggers/{id}（API-71–API-76）。 */
export async function handleTrigger(ctx: RouteContext): Promise<Response> {
  const service = requireTrigger(ctx);
  const { request, url, path, segments, deps } = ctx;
  const actor = actorFrom(request, deps.actor);
  if (segments.length === 1) {
    if (request.method === "GET") {
      return json(pagePayload(await service.list(parseTriggerListQuery(url))));
    }
    if (request.method === "POST") {
      return createWithLocation(
        request,
        TRIGGER_CREATE_FIELDS,
        "/api/v1/triggers",
        actor,
        (body, inputActor) => service.create(body as unknown as CreateTrigger, inputActor),
      );
    }
    throw new NotFoundError("路径", path);
  }

  const id = assertUuid(segments[1], "id");
  if (segments.length === 3 && segments[2] === "tasks") {
    return handleTriggerTasks(ctx);
  }
  if (segments.length === 2) {
    if (request.method === "GET") return json(await service.get(id));
    if (request.method === "PATCH") {
      return updateWithRevision(request, TRIGGER_UPDATE_FIELDS, (revision, body) =>
        service.update(id, revision, body as unknown as UpdateTrigger, actor));
    }
    if (request.method === "DELETE") {
      await service.delete(id, parseIfMatch(request));
      return noContent();
    }
    throw new NotFoundError("路径", path);
  }
  if (segments.length === 3 && segments[2] === "enabled" && request.method === "PATCH") {
    return setEnabledWithRevision(request, (revision, enabled) =>
      service.setEnabled(id, revision, enabled, actor));
  }
  throw new NotFoundError("路径", path);
}
