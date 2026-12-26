import {
  ensureBoolean,
  NameConflictError,
  NotFoundError,
  ReferencedError,
  RevisionConflictError,
  ValidationError,
  type Clock,
  type IdGenerator,
  type Page,
  type PageQuery,
  type Reference,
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
import {
  createPredefinedTaskStore,
  toPredefinedTask,
  toPredefinedTaskSummary,
  toTriggerExecution,
  toTriggerTask,
} from "./store.ts";
import type { PredefinedTaskRow, PredefinedTaskStore, TriggerTaskRow } from "./store.ts";
import {
  normalizeCreatePredefinedTask,
  normalizeCreateTriggerTask,
  normalizeUpdatePredefinedTask,
} from "./validate.ts";
import type {
  CreatePredefinedTask,
  CreateTriggerTask,
  PredefinedTask,
  PredefinedTaskQuery,
  PredefinedTaskService,
  PredefinedTaskSummary,
  TriggerExecution,
  TriggerTask,
  TriggerTaskQuery,
  UpdatePredefinedTask,
} from "./types.ts";
import { processTriggerExecutionTick } from "./worker.ts";

export type PredefinedTaskDeps = {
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

type PredefinedTaskRuntime = {
  deps: PredefinedTaskDeps;
  store: PredefinedTaskStore;
  intervalMs: number;
};

function predefinedTaskNotFound(id: string): NotFoundError {
  return new NotFoundError("预定义任务", id);
}

function triggerTaskNotFound(id: string): NotFoundError {
  return new NotFoundError("触发器任务", id);
}

function actorValue(runtime: PredefinedTaskRuntime, actor: string | undefined): string {
  return actor ?? runtime.deps.actor;
}

async function ensurePredefinedTaskReferences(
  runtime: PredefinedTaskRuntime,
  target: { workflowId: string; harnessId: string },
): Promise<void> {
  await runtime.deps.workflowRead.get(target.workflowId);
  await runtime.deps.harnessRead.get(target.harnessId);
}

async function createPredefinedTask(
  runtime: PredefinedTaskRuntime,
  input: CreatePredefinedTask,
  actor: string | undefined,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeCreatePredefinedTask(input);
  await ensurePredefinedTaskReferences(runtime, normalized);
  const id = runtime.deps.ids.next();
  try {
    await runtime.deps.db.transaction(async (tx) => {
      await runtime.store.insertTask(tx, {
        id,
        ...normalized,
        now: runtime.deps.clock.now(),
        actor: actorValue(runtime, actor),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new NameConflictError(normalized.name);
    if (isReferenceViolation(error)) await ensurePredefinedTaskReferences(runtime, normalized);
    throw error;
  }
  return { id, revision: 1 };
}

async function updatePredefinedTask(
  runtime: PredefinedTaskRuntime,
  id: string,
  revision: number,
  input: UpdatePredefinedTask,
  actor: string | undefined,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeUpdatePredefinedTask(input);
  const current = await runtime.store.findTask(runtime.deps.db, id);
  if (current === null) throw predefinedTaskNotFound(id);
  if (current.revision !== revision) throw new RevisionConflictError(current.revision);
  const values = {
    name: normalized.name ?? current.name,
    workflowId: normalized.workflowId ?? current.workflow_id,
    harnessId: normalized.harnessId ?? current.harness_id,
    workspacePath: normalized.workspacePath ?? current.workspace_path,
    intentTemplate: normalized.intentTemplate ?? current.intent_template,
  };
  await ensurePredefinedTaskReferences(runtime, values);
  const now = runtime.deps.clock.now();
  try {
    await runtime.deps.db.transaction(async (tx) => {
      const locked = await runtime.store.findTask(tx, id, true);
      if (locked === null) throw predefinedTaskNotFound(id);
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
        if (latest === null) throw predefinedTaskNotFound(id);
        throw new RevisionConflictError(latest.revision);
      }
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new NameConflictError(values.name);
    if (isReferenceViolation(error)) await ensurePredefinedTaskReferences(runtime, values);
    throw error;
  }
  return { id, revision: revision + 1 };
}

async function boundTriggerReferences(
  runtime: PredefinedTaskRuntime,
  task: PredefinedTaskRow,
): Promise<Reference[]> {
  const triggerIds = await runtime.store.listTriggerTaskIdsByTask(runtime.deps.db, task.id);
  const references: Reference[] = [];
  for (const triggerId of triggerIds) {
    const trigger = await runtime.deps.trigger.get(triggerId);
    references.push({ type: "trigger", id: trigger.id, name: trigger.name });
  }
  return references;
}

async function deletePredefinedTask(
  runtime: PredefinedTaskRuntime,
  id: string,
  revision: number,
): Promise<void> {
  const current = await runtime.store.findTask(runtime.deps.db, id);
  if (current === null) throw predefinedTaskNotFound(id);
  if (current.revision !== revision) throw new RevisionConflictError(current.revision);
  const asset = { type: "predefined_task", id, name: current.name };
  const references = await boundTriggerReferences(runtime, current);
  if (references.length > 0) throw new ReferencedError(asset, references);
  try {
    await runtime.deps.db.transaction(async (tx) => {
      const changed = await runtime.store.deleteTask(tx, id, revision);
      if (changed === 0) {
        const latest = await runtime.store.findTask(tx, id);
        if (latest === null) throw predefinedTaskNotFound(id);
        throw new RevisionConflictError(latest.revision);
      }
    });
  } catch (error) {
    if (isReferenceViolation(error)) {
      throw new ReferencedError(asset, await boundTriggerReferences(runtime, current));
    }
    throw error;
  }
}

async function getPredefinedTask(
  runtime: PredefinedTaskRuntime,
  id: string,
): Promise<PredefinedTask> {
  const row = await runtime.store.findTask(runtime.deps.db, id);
  if (row === null) throw predefinedTaskNotFound(id);
  return toPredefinedTask(row);
}

async function listPredefinedTasks(
  runtime: PredefinedTaskRuntime,
  query: PredefinedTaskQuery,
): Promise<Page<PredefinedTaskSummary>> {
  const { rows, total } = await runtime.store.listTasks(runtime.deps.db, query);
  return {
    items: rows.map(toPredefinedTaskSummary),
    total,
    limit: query.page.limit,
    offset: query.page.offset,
  };
}

async function listTriggerTasks(
  runtime: PredefinedTaskRuntime,
  query: TriggerTaskQuery,
): Promise<Page<TriggerTask>> {
  await runtime.deps.trigger.get(query.triggerId);
  const { rows, total } = await runtime.store.listTriggerTasks(runtime.deps.db, query);
  return {
    items: rows.map(toTriggerTask),
    total,
    limit: query.page.limit,
    offset: query.page.offset,
  };
}

async function createTriggerTask(
  runtime: PredefinedTaskRuntime,
  triggerId: string,
  input: CreateTriggerTask,
  actor: string | undefined,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeCreateTriggerTask(input);
  await runtime.deps.trigger.get(triggerId);
  const task = await runtime.store.findTask(runtime.deps.db, normalized.predefinedTaskId);
  if (task === null) throw predefinedTaskNotFound(normalized.predefinedTaskId);
  const id = runtime.deps.ids.next();
  try {
    await runtime.deps.db.transaction(async (tx) => {
      await runtime.store.insertTriggerTask(tx, {
        id,
        triggerId,
        predefinedTaskId: normalized.predefinedTaskId,
        enabled: normalized.enabled ?? true,
        now: runtime.deps.clock.now(),
        actor: actorValue(runtime, actor),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ValidationError("predefinedTaskId", "该预定义任务已绑定到此触发器");
    }
    throw error;
  }
  return { id, revision: 1 };
}

async function setTriggerTaskEnabled(
  runtime: PredefinedTaskRuntime,
  input: { id: string; revision: number; enabled: unknown; actor?: string },
): Promise<{ id: string; revision: number }> {
  const enabled = ensureBoolean(input.enabled, "enabled");
  const now = runtime.deps.clock.now();
  await runtime.deps.db.transaction(async (tx) => {
    const current = await runtime.store.findTriggerTask(tx, input.id, true);
    if (current === null) throw triggerTaskNotFound(input.id);
    if (current.revision !== input.revision) throw new RevisionConflictError(current.revision);
    const changed = await runtime.store.setTriggerTaskEnabled(tx, {
      id: input.id,
      revision: input.revision,
      enabled,
      now,
      actor: actorValue(runtime, input.actor),
    });
    if (changed === 0) {
      const latest = await runtime.store.findTriggerTask(tx, input.id);
      if (latest === null) throw triggerTaskNotFound(input.id);
      throw new RevisionConflictError(latest.revision);
    }
  });
  return { id: input.id, revision: input.revision + 1 };
}

async function deleteTriggerTask(
  runtime: PredefinedTaskRuntime,
  id: string,
  revision: number,
): Promise<void> {
  const current = await runtime.store.findTriggerTask(runtime.deps.db, id);
  if (current === null) throw triggerTaskNotFound(id);
  if (current.revision !== revision) throw new RevisionConflictError(current.revision);
  await runtime.deps.db.transaction(async (tx) => {
    const changed = await runtime.store.deleteTriggerTask(tx, id, revision);
    if (changed === 0) {
      const latest = await runtime.store.findTriggerTask(tx, id);
      if (latest === null) throw triggerTaskNotFound(id);
      throw new RevisionConflictError(latest.revision);
    }
  });
}

async function executeTriggerTask(
  runtime: PredefinedTaskRuntime,
  id: string,
  input: { macroTime?: string } | undefined,
  actor: string | undefined,
): Promise<{ runId: string }> {
  const binding = await runtime.store.findTriggerTask(runtime.deps.db, id);
  if (binding === null) throw triggerTaskNotFound(id);
  const task = await runtime.store.findTask(runtime.deps.db, binding.predefined_task_id);
  if (task === null) throw predefinedTaskNotFound(binding.predefined_task_id);
  const trigger = await runtime.deps.trigger.get(binding.trigger_id);
  if (trigger.type !== "timer") {
    throw new ValidationError("triggerId", "只支持 timer 触发器的手动执行");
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

async function listTriggerExecutions(
  runtime: PredefinedTaskRuntime,
  input: { triggerTaskId: string; page: PageQuery },
): Promise<Page<TriggerExecution>> {
  const binding = await runtime.store.findTriggerTask(runtime.deps.db, input.triggerTaskId);
  if (binding === null) throw triggerTaskNotFound(input.triggerTaskId);
  const { rows, total } = await runtime.store.listExecutions(runtime.deps.db, {
    triggerTaskId: input.triggerTaskId,
    limit: input.page.limit,
    offset: input.page.offset,
  });
  return {
    items: rows.map(toTriggerExecution),
    total,
    limit: input.page.limit,
    offset: input.page.offset,
  };
}

export function createPredefinedTaskService(deps: PredefinedTaskDeps): PredefinedTaskService {
  const runtime: PredefinedTaskRuntime = {
    deps,
    store: createPredefinedTaskStore(),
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
      await processTriggerExecutionTick(worker);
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
    createPredefinedTask: (input, actor) => createPredefinedTask(runtime, input, actor),
    updatePredefinedTask: (id, revision, input, actor) =>
      updatePredefinedTask(runtime, id, revision, input, actor),
    deletePredefinedTask: (id, revision) => deletePredefinedTask(runtime, id, revision),
    getPredefinedTask: (id) => getPredefinedTask(runtime, id),
    listPredefinedTasks: (query) => listPredefinedTasks(runtime, query),
    listTriggerTasks: (query) => listTriggerTasks(runtime, query),
    createTriggerTask: (triggerId, input, actor) =>
      createTriggerTask(runtime, triggerId, input, actor),
    setTriggerTaskEnabled: (id, revision, enabled, actor) =>
      setTriggerTaskEnabled(runtime, { id, revision, enabled, actor }),
    deleteTriggerTask: (id, revision) => deleteTriggerTask(runtime, id, revision),
    executeTriggerTask: (id, input, actor) => executeTriggerTask(runtime, id, input, actor),
    listTriggerExecutions: (input) => listTriggerExecutions(runtime, input),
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
