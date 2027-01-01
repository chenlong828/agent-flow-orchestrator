import { NotFoundError, ValidationError } from "../../../core/kernel/index.ts";
import {
  normalizeResumePromptInput,
  type RunListSort,
  type RunService,
  type RunState,
  type RunStopMode,
  type RunVisibility,
} from "../../run/index.ts";
import {
  RUN_START_FIELDS,
  RUN_DECISION_FIELDS,
  RUN_VISIBILITY_FIELDS,
  RUN_CANCEL_FIELDS,
  RUN_RESUME_FIELDS,
} from "../fields.ts";
import { pagePayload } from "../queries.ts";
import { image, json } from "../respond.ts";
import {
  actorFrom,
  assertAllowedFields,
  assertNodeId,
  assertUuid,
  parsePageQuery,
  queryValue,
  readJsonObject,
  readOptionalJsonObject,
} from "../validation.ts";
import { runFileRaw, runRoot } from "./run-file-raw.ts";
import type { RouteContext } from "./types.ts";

const RUN_STATES: RunState[] = ["created", "queued", "running", "waiting_confirm", "waiting_resume", "done"];
const MAX_VISIBILITY_RUNS = 200;

export async function handleRun(ctx: RouteContext): Promise<Response> {
  const { segments } = ctx;
  const runService = requireRun(ctx);
  if (segments.length === 1) return routeRunCollection(ctx, runService);
  const id = assertUuid(segments[1], "id");
  if (segments.length === 2) {
    if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
    return json(await runService.get(id));
  }
  if (segments.length === 3 && segments[2] === "cancel") return cancelRun(ctx, runService, id);
  if (segments.length === 3 && segments[2] === "inputs") return listRunInputs(ctx, runService, id);
  if (segments.length === 5 && segments[2] === "inputs" && segments[4] === "content") {
    return readRunInput(ctx, runService, id, assertUuid(segments[3], "inputId"));
  }
  if (segments.length >= 3 && segments[2] === "nodes") return routeNodeResource(ctx, runService, id, segments);
  if (segments.length >= 3 && segments[2] === "files") return routeFileResource(ctx, runService, id, segments);
  throw new NotFoundError("路径", ctx.path);
}

function routeRunCollection(ctx: RouteContext, runService: RunService): Promise<Response> {
  if (ctx.request.method === "GET") return listRuns(ctx, runService);
  if (ctx.request.method === "PATCH") return patchRunVisibility(ctx, runService);
  throw new NotFoundError("路径", ctx.path);
}

function routeNodeResource(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  segments: string[],
): Promise<Response> {
  const nodeId = assertNodeId(segments[3], "nodeId");
  if (segments.length === 5 && segments[4] === "decision") return decide(ctx, runService, runId, nodeId);
  if (segments.length === 5 && segments[4] === "resume") return resumeNode(ctx, runService, runId, nodeId);
  if (segments.length === 5 && segments[4] === "session-log") return sessionLog(ctx, runService, runId, nodeId);
  if (segments.length === 5 && segments[4] === "prompts") return nodePrompts(ctx, runService, runId, nodeId);
  if (segments[4] === "subagents") return routeSubagentResource(ctx, runService, runId, nodeId, segments);
  if (segments[4] === "session") return routeSessionResource(ctx, runService, runId, nodeId, segments);
  throw new NotFoundError("路径", ctx.path);
}

function routeSubagentResource(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
  segments: string[],
): Promise<Response> {
  if (segments.length === 5) return runNodeSubagents(ctx, runService, runId, nodeId);
  if (segments.length === 6) {
    if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
    return runNodeSubagent(ctx, runService, runId, nodeId, assertSubagentRef(segments[5]));
  }
  throw new NotFoundError("路径", ctx.path);
}

function routeSessionResource(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
  segments: string[],
): Promise<Response> {
  if (segments.length === 5) return runSession(ctx, runService, runId, nodeId);
  if (segments.length === 6 && segments[5] === "events") return runSessionEvents(ctx, runService, runId, nodeId);
  if (segments.length === 6 && segments[5] === "raw") return runSessionRaw(ctx, runService, runId, nodeId);
  if (segments.length === 7 && segments[5] === "events" && segments[6] === "stream") {
    return runSessionStream(ctx, runService, runId, nodeId);
  }
  throw new NotFoundError("路径", ctx.path);
}

const FILE_ROUTES: Record<
  string,
  (ctx: RouteContext, runService: RunService, runId: string) => Promise<Response>
> = {
  content: runFileContent,
  raw: runFileRaw,
};

function routeFileResource(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  segments: string[],
): Promise<Response> {
  if (segments.length === 3) return runFiles(ctx, runService, runId);
  const handler = FILE_ROUTES[segments[3] ?? ""];
  if (segments.length === 4 && handler !== undefined) return handler(ctx, runService, runId);
  throw new NotFoundError("路径", ctx.path);
}

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(field, "必须是非空字符串");
  }
  return value;
}

export async function startRun(ctx: RouteContext, workflowId: string): Promise<Response> {
  const runService = requireRun(ctx);
  const body = await readJsonObject(ctx.request, RUN_START_FIELDS);
  const harnessId = assertUuid(
    typeof body.harnessId === "string" ? body.harnessId : undefined,
    "harnessId",
  );
  const workspacePath = requiredString(body, "workspacePath");
  const intentMarkdown = requiredString(body, "intentMarkdown");
  let autoConfirm: boolean | undefined;
  if (body.autoConfirm !== undefined) {
    if (typeof body.autoConfirm !== "boolean") {
      throw new ValidationError("autoConfirm", "必须是布尔值");
    }
    autoConfirm = body.autoConfirm;
  }
  const inputs = parseStartInputs(body.inputs);
  const detail = await runService.start({
    workflowId,
    harnessId,
    workspacePath,
    intentMarkdown,
    ...(autoConfirm === undefined ? {} : { autoConfirm }),
    ...(inputs === undefined ? {} : { inputs }),
    actor: actorFrom(ctx.request, ctx.deps.actor),
  });
  return json({ runId: detail.runId }, 201, { Location: `/api/v1/runs/${detail.runId}` });
}

function parseStartInputs(value: unknown): { inputId: string }[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new ValidationError("inputs", "必须是数组");
  return value.map((item, index) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError(`inputs[${index}]`, "必须是对象");
    }
    assertAllowedFields(item as Record<string, unknown>, ["inputId"], `inputs[${index}]`);
    const inputId = (item as Record<string, unknown>).inputId;
    return { inputId: assertUuid(typeof inputId === "string" ? inputId : undefined, `inputs[${index}].inputId`) };
  });
}

function listRunInputs(ctx: RouteContext, runService: RunService, runId: string): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  return runService.listInputs(runId).then((items) => json({ items }));
}

async function readRunInput(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  inputId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const content = await runService.readInput(runId, inputId);
  return image(content);
}

function requireRun(ctx: RouteContext): RunService {
  if (ctx.deps.runService === undefined) throw new ValidationError("path", "运行编排未装配");
  return ctx.deps.runService;
}

function parseRunStates(url: URL): RunState[] | undefined {
  const values = url.searchParams.getAll("state");
  if (values.length === 0) return undefined;
  const states: RunState[] = [];
  for (const value of values) {
    if (!RUN_STATES.includes(value as RunState)) {
      throw new ValidationError("state", `必须是 ${RUN_STATES.join(" / ")} 之一`);
    }
    if (!states.includes(value as RunState)) states.push(value as RunState);
  }
  return states;
}

function parseRunSort(url: URL): RunListSort | undefined {
  const raw = queryValue(url, "sort");
  if (raw === undefined) return undefined;
  if (raw === "created" || raw === "queue") return raw;
  throw new ValidationError("sort", "必须是 created 或 queue");
}

function parseRunVisibility(url: URL): RunVisibility {
  const raw = queryValue(url, "hidden");
  if (raw === undefined || raw === "false") return "visible";
  if (raw === "true") return "hidden";
  if (raw === "all") return "all";
  throw new ValidationError("hidden", "必须是 true、false 或 all");
}

const MAX_RUN_SEARCH_CODE_POINTS = 200;
const ISO_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

type ParsedRunInstant = { iso: string; epochNanos: bigint };

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** 严格校验带时区的 ISO-8601/RFC 3339 日期时间，并按纳秒精度比较先后。 */
function parseRunInstant(raw: string, field: string): ParsedRunInstant {
  const match = ISO_DATETIME_PATTERN.exec(raw);
  if (match === null) {
    throw new ValidationError(
      field,
      "必须是带时区的 ISO-8601 日期时间（如 2026-12-28T07:20:00.000Z）",
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] ?? "";
  const zone = match[8]!;
  const validDate = year >= 1
    && month >= 1
    && month <= 12
    && day >= 1
    && day <= daysInMonth(year, month)
    && hour <= 23
    && minute <= 59
    && second <= 59;
  if (!validDate) throw new ValidationError(field, "不是有效的日期时间");
  let offsetSeconds = 0;
  if (zone !== "Z") {
    const sign = match[9] === "-" ? -1 : 1;
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    const validOffset = offsetHour <= 14
      && offsetMinute <= 59
      && (offsetHour < 14 || offsetMinute === 0);
    if (!validOffset) throw new ValidationError(field, "不是有效的时区偏移");
    offsetSeconds = sign * (offsetHour * 3600 + offsetMinute * 60);
  }
  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day);
  utc.setUTCHours(hour, minute, second, 0);
  const epochSeconds = Math.floor(utc.getTime() / 1000) - offsetSeconds;
  const fractionNanos = BigInt((fraction + "000000000").slice(0, 9));
  return {
    iso: raw,
    epochNanos: BigInt(epochSeconds) * 1_000_000_000n + fractionNanos,
  };
}

function parseRunSearch(url: URL): string | undefined {
  const raw = queryValue(url, "q");
  if (raw === undefined) return undefined;
  const value = raw.trim();
  if (value === "") return undefined;
  if (Array.from(value).length > MAX_RUN_SEARCH_CODE_POINTS) {
    throw new ValidationError("q", `不能超过 ${MAX_RUN_SEARCH_CODE_POINTS} 个字符`);
  }
  return value;
}

function parseRunCreatedRange(url: URL): { createdFrom?: string; createdTo?: string } {
  const rawFrom = queryValue(url, "createdFrom");
  const rawTo = queryValue(url, "createdTo");
  const from = rawFrom === undefined ? undefined : parseRunInstant(rawFrom, "createdFrom");
  const to = rawTo === undefined ? undefined : parseRunInstant(rawTo, "createdTo");
  if (from !== undefined && to !== undefined && from.epochNanos > to.epochNanos) {
    throw new ValidationError("createdTo", "createdTo 不能早于 createdFrom");
  }
  return {
    ...(from === undefined ? {} : { createdFrom: from.iso }),
    ...(to === undefined ? {} : { createdTo: to.iso }),
  };
}

function parseVisibilityRunIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError("runIds", "必须是非空数组");
  }
  if (value.length > MAX_VISIBILITY_RUNS) {
    throw new ValidationError("runIds", `一次最多 ${MAX_VISIBILITY_RUNS} 条`);
  }
  const runIds = value.map((item, index) =>
    assertUuid(typeof item === "string" ? item : undefined, `runIds[${index}]`),
  );
  if (new Set(runIds).size !== runIds.length) {
    throw new ValidationError("runIds", "不能重复");
  }
  return runIds;
}

async function listRuns(ctx: RouteContext, runService: RunService): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const states = parseRunStates(ctx.url);
  const workflowId = queryValue(ctx.url, "workflowId");
  if (workflowId !== undefined) assertUuid(workflowId, "workflowId");
  const clientId = queryValue(ctx.url, "clientId");
  const workspacePath = queryValue(ctx.url, "workspacePath");
  const q = parseRunSearch(ctx.url);
  const createdRange = parseRunCreatedRange(ctx.url);
  const sort = parseRunSort(ctx.url);
  const page = await runService.list({
    ...(workflowId === undefined ? {} : { workflowId }),
    ...(states === undefined ? {} : { states }),
    ...(clientId === undefined ? {} : { clientId }),
    ...(workspacePath === undefined ? {} : { workspacePath }),
    ...(q === undefined ? {} : { q }),
    ...createdRange,
    ...(sort === undefined ? {} : { sort }),
    hidden: parseRunVisibility(ctx.url),
    page: parsePageQuery(ctx.url),
  });
  return json(pagePayload(page));
}

async function patchRunVisibility(ctx: RouteContext, runService: RunService): Promise<Response> {
  const body = await readJsonObject(ctx.request, RUN_VISIBILITY_FIELDS);
  const runIds = parseVisibilityRunIds(body.runIds);
  if (typeof body.hidden !== "boolean") {
    throw new ValidationError("hidden", "必须是布尔值");
  }
  return json(await runService.setVisibility({ runIds, hidden: body.hidden }));
}

async function cancelRun(ctx: RouteContext, runService: RunService, runId: string): Promise<Response> {
  if (ctx.request.method !== "POST") throw new NotFoundError("路径", ctx.path);
  const body = await readOptionalJsonObject(ctx.request, RUN_CANCEL_FIELDS);
  let mode: RunStopMode = "terminate";
  if (body.mode !== undefined) {
    if (body.mode !== "pause" && body.mode !== "terminate") {
      throw new ValidationError("mode", "必须是 pause 或 terminate");
    }
    mode = body.mode;
  }
  return json(await runService.cancel(runId, actorFrom(ctx.request, ctx.deps.actor), mode));
}

async function decide(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "POST") throw new NotFoundError("路径", ctx.path);
  const body = await readJsonObject(ctx.request, RUN_DECISION_FIELDS);
  if (body.decision !== "pass" && body.decision !== "reject") {
    throw new ValidationError("decision", "必须是 pass 或 reject");
  }
  return json(
    await runService.decide({
      runId,
      nodeId,
      decision: body.decision,
      comment: typeof body.comment === "string" ? body.comment : null,
      actor: actorFrom(ctx.request, ctx.deps.actor) ?? null,
    }),
  );
}

async function resumeNode(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "POST") throw new NotFoundError("路径", ctx.path);
  const body = await readOptionalJsonObject(ctx.request, RUN_RESUME_FIELDS);
  const prompt = body.prompt === undefined ? undefined : normalizeResumePromptInput(body.prompt);
  return json(
    await runService.resumeNode({
      runId,
      nodeId,
      actor: actorFrom(ctx.request, ctx.deps.actor) ?? null,
      ...(prompt === undefined ? {} : { prompt }),
    }),
  );
}

async function nodePrompts(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  return json(await runService.listNodePrompts({ runId, nodeId }));
}

async function sessionLog(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  assertNodeId(nodeId, "nodeId");
  const visit = queryValue(ctx.url, "visit");
  const attempt = queryValue(ctx.url, "attempt");
  const parsedVisit = visit === undefined ? undefined : Number(visit);
  if (parsedVisit !== undefined && (!Number.isInteger(parsedVisit) || parsedVisit < 1)) {
    throw new ValidationError("visit", "必须是正整数");
  }
  const parsedAttempt = attempt === undefined ? undefined : Number(attempt);
  if (parsedAttempt !== undefined && (!Number.isInteger(parsedAttempt) || parsedAttempt < 1)) {
    throw new ValidationError("attempt", "必须是正整数");
  }
  const log = await runService.readSessionLog({
    runId,
    nodeId,
    ...(parsedVisit === undefined ? {} : { visit: parsedVisit }),
    ...(parsedAttempt === undefined ? {} : { attempt: parsedAttempt }),
  });
  if (log === null) throw new NotFoundError("会话日志", `${runId}/${nodeId}`);
  return new Response(log.stream as unknown as BodyInit, {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson",
      "content-encoding": "gzip",
      "content-length": String(log.sizeBytes),
      "x-checksum-sha256": log.sha256,
      "x-content-type-options": "nosniff",
    },
  });
}


function runVisit(ctx: RouteContext): number | undefined {
  const raw = queryValue(ctx.url, "visit");
  if (raw === undefined) return undefined;
  const visit = Number(raw);
  if (!Number.isInteger(visit) || visit < 1) throw new ValidationError("visit", "必须是正整数");
  return visit;
}

function runLimit(ctx: RouteContext): number | undefined {
  const raw = queryValue(ctx.url, "limit");
  if (raw === undefined) return undefined;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new ValidationError("limit", "必须是 1..1000 的整数");
  }
  return limit;
}

const SUBAGENT_REF_PATTERN = /^sa_[A-Za-z0-9_-]{22}$/;
const SUBAGENT_SEQ_CURSOR_PATTERN = /^\d+$/;
const SUBAGENT_LIST_CURSOR_MAX = 128;

function assertSubagentRef(value: string | undefined): string {
  if (value === undefined || !SUBAGENT_REF_PATTERN.test(value)) {
    throw new ValidationError("subagentRef", "必须形如 sa_ + 22 位 base64url 字符");
  }
  return value;
}

function runSubagentLimit(ctx: RouteContext): number | undefined {
  const raw = queryValue(ctx.url, "limit");
  if (raw === undefined) return undefined;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new ValidationError("limit", "必须是 1..200 的整数");
  }
  return limit;
}

function runSubagentListCursor(ctx: RouteContext): string | undefined {
  const raw = queryValue(ctx.url, "cursor");
  if (raw === undefined) return undefined;
  if (raw === "" || raw.length > SUBAGENT_LIST_CURSOR_MAX) {
    throw new ValidationError("cursor", "必须是非空字符串且不超过 128 字符");
  }
  return raw;
}

function runSubagentDetailCursor(ctx: RouteContext): string | undefined {
  const raw = queryValue(ctx.url, "cursor");
  if (raw === undefined) return undefined;
  if (!SUBAGENT_SEQ_CURSOR_PATTERN.test(raw)) {
    throw new ValidationError("cursor", "必须是非负整数字符串");
  }
  return raw;
}

async function runNodeSubagents(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const visit = runVisit(ctx);
  const limit = runSubagentLimit(ctx);
  const cursor = runSubagentListCursor(ctx);
  return json(
    await runService.listNodeSubagents({
      runId,
      nodeId,
      ...(visit === undefined ? {} : { visit }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    }),
  );
}

async function runNodeSubagent(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
  subagentRef: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const visit = runVisit(ctx);
  const limit = runSubagentLimit(ctx);
  const cursor = runSubagentDetailCursor(ctx);
  return json(
    await runService.getNodeSubagent({
      runId,
      nodeId,
      subagentRef,
      ...(visit === undefined ? {} : { visit }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    }),
  );
}

async function runFiles(ctx: RouteContext, runService: RunService, runId: string): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  return json(
    await runService.listFiles({
      runId,
      root: runRoot(queryValue(ctx.url, "root")),
      path: queryValue(ctx.url, "path") ?? "",
    }),
  );
}

async function runFileContent(ctx: RouteContext, runService: RunService, runId: string): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const path = queryValue(ctx.url, "path");
  if (path === undefined || path === "") throw new ValidationError("path", "不能为空");
  return json(
    await runService.readFile({
      runId,
      root: runRoot(queryValue(ctx.url, "root")),
      path,
    }),
  );
}

async function runSession(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const visit = runVisit(ctx);
  return json(
    await runService.getSession({
      runId,
      nodeId,
      ...(visit === undefined ? {} : { visit }),
    }),
  );
}

async function runSessionEvents(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const visit = runVisit(ctx);
  const limit = runLimit(ctx);
  const cursor = queryValue(ctx.url, "cursor");
  return json(
    await runService.listSessionEvents({
      runId,
      nodeId,
      ...(visit === undefined ? {} : { visit }),
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
    }),
  );
}

async function runSessionStream(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const visit = runVisit(ctx);
  const stream = await runService.openSessionEvents({
    runId,
    nodeId,
    ...(visit === undefined ? {} : { visit }),
    ...(ctx.request.headers.get("last-event-id") === null
      ? {}
      : { lastEventId: ctx.request.headers.get("last-event-id") as string }),
  });
  return new Response(stream as unknown as BodyInit, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}

async function runSessionRaw(
  ctx: RouteContext,
  runService: RunService,
  runId: string,
  nodeId: string,
): Promise<Response> {
  if (ctx.request.method !== "GET") throw new NotFoundError("路径", ctx.path);
  const visit = runVisit(ctx);
  const raw = await runService.openSessionRaw({
    runId,
    nodeId,
    ...(visit === undefined ? {} : { visit }),
  });
  return new Response(raw.stream as unknown as BodyInit, {
    status: 200,
    headers: {
      "content-type": "application/zstd",
      "content-length": String(raw.sizeBytes),
      "x-checksum-sha256": raw.sha256,
      ...(raw.etag === undefined ? {} : { etag: raw.etag }),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
