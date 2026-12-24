import { NotFoundError, ValidationError, type Page } from "../../../core/kernel/index.ts";
import type {
  CreateScheduledTask,
  ScheduledTaskService,
  UpdateScheduledTask,
} from "../../schedule-task/index.ts";
import type {
  CreateTrigger,
  TriggerService,
  UpdateTrigger,
} from "../../trigger/index.ts";
import {
  SCHEDULED_TASK_CREATE_FIELDS,
  SCHEDULED_TASK_EXECUTE_FIELDS,
  SCHEDULED_TASK_UPDATE_FIELDS,
  TRIGGER_CREATE_FIELDS,
  TRIGGER_UPDATE_FIELDS,
} from "../fields.ts";
import {
  pagePayload,
  parseScheduledTaskListQuery,
  parseTriggerListQuery,
} from "../queries.ts";
import { json, noContent } from "../respond.ts";
import {
  actorFrom,
  assertUuid,
  parseIfMatch,
  parsePageQuery,
  readOptionalJsonObject,
} from "../validation.ts";
import {
  createWithLocation,
  setEnabledWithRevision,
  updateWithRevision,
} from "./schedule-write.ts";
import type { RouteContext } from "./types.ts";

export type ScheduleResourceKind = "trigger" | "scheduled-task";
type ScheduleService = TriggerService | ScheduledTaskService;

function resolveService(ctx: RouteContext, kind: ScheduleResourceKind): ScheduleService {
  if (kind === "trigger") {
    if (ctx.deps.triggerService === undefined) {
      throw new ValidationError("path", "触发器管理未装配");
    }
    return ctx.deps.triggerService;
  }
  if (ctx.deps.scheduleTaskService === undefined) {
    throw new ValidationError("path", "计划任务管理未装配");
  }
  return ctx.deps.scheduleTaskService;
}

async function listPage(
  kind: ScheduleResourceKind,
  service: ScheduleService,
  url: URL,
): Promise<Page<unknown>> {
  if (kind === "trigger") return (service as TriggerService).list(parseTriggerListQuery(url));
  return (service as ScheduledTaskService).list(parseScheduledTaskListQuery(url));
}

async function createResource(
  ctx: RouteContext,
  kind: ScheduleResourceKind,
  service: ScheduleService,
  actor: string,
): Promise<Response> {
  const fields = kind === "trigger" ? TRIGGER_CREATE_FIELDS : SCHEDULED_TASK_CREATE_FIELDS;
  const prefix = kind === "trigger" ? "/api/v1/triggers" : "/api/v1/scheduled-tasks";
  return createWithLocation(ctx.request, fields, prefix, actor, (body, inputActor) =>
    kind === "trigger"
      ? (service as TriggerService).create(body as unknown as CreateTrigger, inputActor)
      : (service as ScheduledTaskService).create(body as unknown as CreateScheduledTask, inputActor));
}

async function updateResource(
  ctx: RouteContext,
  kind: ScheduleResourceKind,
  service: ScheduleService,
  id: string,
  actor: string,
): Promise<Response> {
  if (kind === "trigger") {
    return updateWithRevision(ctx.request, TRIGGER_UPDATE_FIELDS, (revision, body) =>
      (service as TriggerService).update(id, revision, body as unknown as UpdateTrigger, actor));
  }
  return updateWithRevision(ctx.request, SCHEDULED_TASK_UPDATE_FIELDS, (revision, body) =>
    (service as ScheduledTaskService).update(
      id,
      revision,
      body as unknown as UpdateScheduledTask,
      actor,
    ));
}

async function executeScheduledTask(
  ctx: RouteContext,
  service: ScheduledTaskService,
  id: string,
  actor: string,
): Promise<Response> {
  const body = await readOptionalJsonObject(ctx.request, SCHEDULED_TASK_EXECUTE_FIELDS);
  const result = await service.execute(
    id,
    { macroTime: body.macroTime as string | undefined },
    actor,
  );
  return json(result, 201, { Location: `/api/v1/runs/${result.runId}` });
}

async function handleExtraRoute(
  ctx: RouteContext,
  kind: ScheduleResourceKind,
  service: ScheduleService,
  id: string,
  actor: string,
): Promise<Response | null> {
  const method = ctx.request.method;
  const segment = ctx.segments[2];
  if (segment === "enabled" && method === "PATCH") {
    return setEnabledWithRevision(ctx.request, (revision, enabled) =>
      service.setEnabled(id, revision, enabled, actor));
  }
  if (kind !== "scheduled-task") return null;
  const taskService = service as ScheduledTaskService;
  if (segment === "execute" && method === "POST") {
    return executeScheduledTask(ctx, taskService, id, actor);
  }
  if (segment === "executions" && method === "GET") {
    const page = parsePageQuery(ctx.url);
    return json(
      pagePayload(await taskService.listExecutions({ taskId: id, page })),
    );
  }
  return null;
}

/** 触发器与计划任务共用的 REST 资源路由；资源类型由 kind 区分。 */
export async function handleScheduleResource(
  ctx: RouteContext,
  kind: ScheduleResourceKind,
): Promise<Response> {
  const service = resolveService(ctx, kind);
  const { request, url, path, segments, deps } = ctx;
  const actor = actorFrom(request, deps.actor);
  if (segments.length === 1) {
    if (request.method === "GET") {
      return json(pagePayload(await listPage(kind, service, url)));
    }
    if (request.method === "POST") {
      return createResource(ctx, kind, service, actor);
    }
    throw new NotFoundError("路径", path);
  }

  const id = assertUuid(segments[1], "id");
  if (segments.length === 2) {
    if (request.method === "GET") return json(await service.get(id));
    if (request.method === "PATCH") {
      return updateResource(ctx, kind, service, id, actor);
    }
    if (request.method === "DELETE") {
      await service.delete(id, parseIfMatch(request));
      return noContent();
    }
    throw new NotFoundError("路径", path);
  }

  if (segments.length === 3) {
    const extra = await handleExtraRoute(ctx, kind, service, id, actor);
    if (extra !== null) return extra;
  }
  throw new NotFoundError("路径", path);
}
