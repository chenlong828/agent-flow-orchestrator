import {
  ensureBoolean,
  NameConflictError,
  NotFoundError,
  RevisionConflictError,
  ValidationError,
  type Clock,
  type IdGenerator,
  type Page,
  type PageQuery,
} from "../../core/kernel/index.ts";
import {
  isReferenceViolation,
  isUniqueViolation,
  type Db,
} from "../../core/platform/index.ts";
import type { HarnessRead } from "../harness/index.ts";
import type { RunService } from "../run/index.ts";
import type { TriggerService } from "../trigger/index.ts";
import type { WorkflowRead } from "../workflow/index.ts";
import { parseMacroTime, renderIntentTemplate } from "./macros.ts";
import { createScheduledTaskStore, toScheduledExecution, toScheduledTask, toScheduledTaskSummary } from "./store.ts";
import type { ScheduledTaskStore } from "./store.ts";
import {
  normalizeCreateScheduledTask,
  normalizeUpdateScheduledTask,
} from "./validate.ts";
import type {
  CreateScheduledTask,
  ScheduledExecution,
  ScheduledTask,
  ScheduledTaskQuery,
  ScheduledTaskService,
  ScheduledTaskSummary,
  UpdateScheduledTask,
} from "./types.ts";
import { processScheduleTick } from "./worker.ts";

export type ScheduledTaskDeps = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  actor: string;
  trigger: Pick<TriggerService, "get" | "listPendingOccurrences" | "markOccurrenceProcessed">;
  run: Pick<RunService, "start">;
  workflowRead: Pick<WorkflowRead, "get">;
  harnessRead: Pick<HarnessRead, "get">;
  /** 触发消费与启动处理间隔；缺省 1000ms。 */
  intervalMs?: number;
  /** 后台循环异常回调；由组合根提供日志或告警，组件不直接写日志。 */
  onError: (error: unknown) => void;
};

type ScheduledTaskRuntime = {
  deps: ScheduledTaskDeps;
  store: ScheduledTaskStore;
  intervalMs: number;
};

type ReferenceTarget = {
  triggerId: string;
  workflowId: string;
  harnessId: string;
};

function notFound(id: string): NotFoundError {
  return new NotFoundError("计划任务", id);
}

function actorValue(runtime: ScheduledTaskRuntime, actor: string | undefined): string {
  return actor ?? runtime.deps.actor;
}

async function ensureReferences(
  runtime: ScheduledTaskRuntime,
  target: ReferenceTarget,
): Promise<void> {
  const trigger = await runtime.deps.trigger.get(target.triggerId);
  if (trigger.type !== "timer") {
    throw new ValidationError("triggerId", "只支持 timer 触发器");
  }
  await runtime.deps.workflowRead.get(target.workflowId);
  await runtime.deps.harnessRead.get(target.harnessId);
}

function targetOf(input: CreateScheduledTask): ReferenceTarget {
  return {
    triggerId: input.triggerId,
    workflowId: input.workflowId,
    harnessId: input.harnessId,
  };
}

async function createScheduledTask(
  runtime: ScheduledTaskRuntime,
  input: CreateScheduledTask,
  actor: string | undefined,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeCreateScheduledTask(input);
  const enabled = normalized.enabled ?? true;
  await ensureReferences(runtime, targetOf(normalized));
  const id = runtime.deps.ids.next();
  try {
    await runtime.deps.db.transaction(async (tx) => {
      await runtime.store.insertTask(tx, {
        id,
        name: normalized.name,
        triggerId: normalized.triggerId,
        workflowId: normalized.workflowId,
        harnessId: normalized.harnessId,
        workspacePath: normalized.workspacePath,
        intentTemplate: normalized.intentTemplate,
        enabled,
        now: runtime.deps.clock.now(),
        actor: actorValue(runtime, actor),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new NameConflictError(normalized.name);
    if (isReferenceViolation(error)) {
      await ensureReferences(runtime, targetOf(normalized));
    }
    throw error;
  }
  return { id, revision: 1 };
}

async function updateScheduledTask(
  runtime: ScheduledTaskRuntime,
  id: string,
  revision: number,
  input: UpdateScheduledTask,
  actor: string | undefined,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeUpdateScheduledTask(input);
  const current = await runtime.store.findTask(runtime.deps.db, id);
  if (current === null) throw notFound(id);
  if (current.revision !== revision) throw new RevisionConflictError(current.revision);
  const target = {
    triggerId: normalized.triggerId ?? current.trigger_id,
    workflowId: normalized.workflowId ?? current.workflow_id,
    harnessId: normalized.harnessId ?? current.harness_id,
  };
  const values = {
    name: normalized.name ?? current.name,
    ...target,
    workspacePath: normalized.workspacePath ?? current.workspace_path,
    intentTemplate: normalized.intentTemplate ?? current.intent_template,
  };
  await ensureReferences(runtime, target);
  const now = runtime.deps.clock.now();
  try {
    await runtime.deps.db.transaction(async (tx) => {
      const locked = await runtime.store.findTask(tx, id, true);
      if (locked === null) throw notFound(id);
      if (locked.revision !== revision) throw new RevisionConflictError(locked.revision);
      const changed = await runtime.store.updateTask(tx, {
        id,
        revision,
        ...values,
        now,
        actor: actorValue(runtime, actor),
      });
      if (changed === 0) {
        const latest = await runtime.store.findTask(tx, id);
        if (latest === null) throw notFound(id);
        throw new RevisionConflictError(latest.revision);
      }
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new NameConflictError(values.name);
    if (isReferenceViolation(error)) {
      await ensureReferences(runtime, target);
    }
    throw error;
  }
  return { id, revision: revision + 1 };
}

async function setTaskEnabled(
  runtime: ScheduledTaskRuntime,
  input: { id: string; revision: number; enabled: unknown; actor?: string },
): Promise<{ id: string; revision: number }> {
  const enabledValue = ensureBoolean(input.enabled, "enabled");
  const now = runtime.deps.clock.now();
  await runtime.deps.db.transaction(async (tx) => {
    const current = await runtime.store.findTask(tx, input.id, true);
    if (current === null) throw notFound(input.id);
    if (current.revision !== input.revision) throw new RevisionConflictError(current.revision);
    const changed = await runtime.store.setEnabled(tx, {
      id: input.id,
      revision: input.revision,
      enabled: enabledValue,
      now,
      actor: actorValue(runtime, input.actor),
    });
    if (changed === 0) {
      const latest = await runtime.store.findTask(tx, input.id);
      if (latest === null) throw notFound(input.id);
      throw new RevisionConflictError(latest.revision);
    }
  });
  return { id: input.id, revision: input.revision + 1 };
}

async function deleteScheduledTask(
  runtime: ScheduledTaskRuntime,
  id: string,
  revision: number,
): Promise<void> {
  const current = await runtime.store.findTask(runtime.deps.db, id);
  if (current === null) throw notFound(id);
  if (current.revision !== revision) throw new RevisionConflictError(current.revision);
  await runtime.deps.db.transaction(async (tx) => {
    const changed = await runtime.store.deleteTask(tx, id, revision);
    if (changed === 0) {
      const latest = await runtime.store.findTask(tx, id);
      if (latest === null) throw notFound(id);
      throw new RevisionConflictError(latest.revision);
    }
  });
}

async function getScheduledTask(
  runtime: ScheduledTaskRuntime,
  id: string,
): Promise<ScheduledTask> {
  const row = await runtime.store.findTask(runtime.deps.db, id);
  if (row === null) throw notFound(id);
  return toScheduledTask(row);
}

async function listScheduledTasks(
  runtime: ScheduledTaskRuntime,
  query: ScheduledTaskQuery,
): Promise<Page<ScheduledTaskSummary>> {
  const { rows, total } = await runtime.store.listTasks(runtime.deps.db, query);
  return {
    items: rows.map(toScheduledTaskSummary),
    total,
    limit: query.page.limit,
    offset: query.page.offset,
  };
}

async function listTaskExecutions(
  runtime: ScheduledTaskRuntime,
  input: { taskId: string; page: PageQuery },
): Promise<Page<ScheduledExecution>> {
  const task = await runtime.store.findTask(runtime.deps.db, input.taskId);
  if (task === null) throw notFound(input.taskId);
  const { rows, total } = await runtime.store.listExecutions(runtime.deps.db, {
    taskId: input.taskId,
    limit: input.page.limit,
    offset: input.page.offset,
  });
  return {
    items: rows.map(toScheduledExecution),
    total,
    limit: input.page.limit,
    offset: input.page.offset,
  };
}

async function executeTask(
  runtime: ScheduledTaskRuntime,
  id: string,
  input: { macroTime?: string } | undefined,
  actor: string | undefined,
): Promise<{ runId: string }> {
  const task = await runtime.store.findTask(runtime.deps.db, id);
  if (task === null) throw notFound(id);
  const trigger = await runtime.deps.trigger.get(task.trigger_id);
  if (trigger.type !== "timer") {
    throw new ValidationError("triggerId", "只支持 timer 触发器");
  }
  const time = parseMacroTime(input?.macroTime, runtime.deps.clock.now());
  const intentMarkdown = renderIntentTemplate(task.intent_template, {
    time,
    timezone: trigger.config.timezone,
    workspacePath: task.workspace_path,
  });
  const run = await runtime.deps.run.start({
    workflowId: task.workflow_id,
    harnessId: task.harness_id,
    workspacePath: task.workspace_path,
    intentMarkdown,
    autoConfirm: false,
    actor: actor ?? runtime.deps.actor,
  });
  return { runId: run.runId };
}

export function createScheduledTaskService(deps: ScheduledTaskDeps): ScheduledTaskService {
  const runtime: ScheduledTaskRuntime = {
    deps,
    store: createScheduledTaskStore(),
    intervalMs: deps.intervalMs ?? 1000,
  };
  const worker = {
    db: deps.db,
    clock: deps.clock,
    ids: deps.ids,
    store: runtime.store,
    trigger: deps.trigger,
    run: deps.run,
  };
  let timer: ReturnType<typeof setInterval> | null = null;
  let tickRunning = false;

  async function tick(): Promise<void> {
    if (tickRunning) return;
    tickRunning = true;
    try {
      await processScheduleTick(worker);
    } finally {
      tickRunning = false;
    }
  }

  function tickInBackground(): void {
    void tick().catch((error) => {
      runtime.deps.onError(error);
    });
  }

  return {
    create: (input, actor) => createScheduledTask(runtime, input, actor),
    update: (id, revision, input, actor) =>
      updateScheduledTask(runtime, id, revision, input, actor),
    setEnabled: (id, revision, enabled, actor) =>
      setTaskEnabled(runtime, { id, revision, enabled, actor }),
    delete: (id, revision) => deleteScheduledTask(runtime, id, revision),
    get: (id) => getScheduledTask(runtime, id),
    list: (query) => listScheduledTasks(runtime, query),
    execute: (id, input, actor) => executeTask(runtime, id, input, actor),
    listExecutions: (input) => listTaskExecutions(runtime, input),
    start: async () => {
      if (timer !== null) return;
      timer = setInterval(tickInBackground, runtime.intervalMs);
    },
    stop: () => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },
    tick,
  };
}
