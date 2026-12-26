import {
  ensureBoolean,
  InvalidStateError,
  NameConflictError,
  NotFoundError,
  ReferencedError,
  RevisionConflictError,
  ValidationError,
  type Clock,
  type IdGenerator,
  type Page,
  type PredefinedTaskReferenceReader,
} from "../../core/kernel/index.ts";
import {
  isReferenceViolation,
  isUniqueViolation,
  type Db,
} from "../../core/platform/index.ts";
import { nextTriggerAt } from "./recurrence.ts";
import {
  createTriggerStore,
  toOccurrence,
  toTrigger,
  type TriggerRootRow,
  type TriggerStore,
} from "./store.ts";
import { normalizeTriggerCreate, normalizeTriggerUpdate } from "./validate.ts";
import type {
  CreateTrigger,
  Trigger,
  TriggerOccurrence,
  TriggerQuery,
  TriggerService,
  UpdateTrigger,
} from "./types.ts";

export type TriggerDeps = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  references: PredefinedTaskReferenceReader;
  actor: string;
  /** 定时循环间隔；缺省 1000ms。 */
  intervalMs?: number;
  /** 后台循环异常回调；由组合根提供日志或告警，组件不直接写日志。 */
  onError: (error: unknown) => void;
};

type TriggerRuntime = {
  deps: TriggerDeps;
  store: TriggerStore;
  intervalMs: number;
};

const DUE_BATCH_SIZE = 100;

function nowDate(row: TriggerRootRow): Date | null {
  return row.next_fire_at === null ? null : new Date(row.next_fire_at);
}

function actorValue(runtime: TriggerRuntime, actor: string | undefined): string {
  return actor ?? runtime.deps.actor;
}

function notFound(id: string): NotFoundError {
  return new NotFoundError("触发器", id);
}

async function createTrigger(
  runtime: TriggerRuntime,
  input: CreateTrigger,
  actor: string | undefined,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeTriggerCreate(input);
  const now = runtime.deps.clock.now();
  const next = nextTriggerAt(normalized.config, now);
  if (next === null) throw new ValidationError("config", "没有未来的触发时刻");
  const enabled = normalized.enabled ?? true;
  const id = runtime.deps.ids.next();
  try {
    await runtime.deps.db.transaction(async (tx) => {
      await runtime.store.insertRoot(tx, {
        id,
        name: normalized.name,
        type: normalized.type,
        config: normalized.config,
        enabled,
        nextFireAt: enabled ? next : null,
        now,
        actor: actorValue(runtime, actor),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new NameConflictError(normalized.name);
    throw error;
  }
  return { id, revision: 1 };
}

function nextForUpdate(
  current: TriggerRootRow,
  config: TriggerRootRow["config"],
  now: Date,
  configChanged: boolean,
): Date | null {
  if (!configChanged) return current.enabled ? nowDate(current) : null;
  const next = nextTriggerAt(config, now);
  if (next === null) throw new ValidationError("config", "没有未来的触发时刻");
  return current.enabled ? next : null;
}

async function updateTrigger(
  runtime: TriggerRuntime,
  id: string,
  revision: number,
  input: UpdateTrigger,
  actor: string | undefined,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeTriggerUpdate(input);
  const now = runtime.deps.clock.now();
  try {
    await runtime.deps.db.transaction(async (tx) => {
      const current = await runtime.store.findRoot(tx, id, true);
      if (current === null) throw notFound(id);
      if (current.revision !== revision) throw new RevisionConflictError(current.revision);
      const config = normalized.config ?? current.config;
      const name = normalized.name ?? current.name;
      const nextFireAt = nextForUpdate(current, config, now, normalized.config !== undefined);
      if (current.enabled && nextFireAt === null) {
        throw new ValidationError("config", "没有未来的触发时刻");
      }
      const changed = await runtime.store.updateRoot(tx, {
        id,
        name,
        type: current.type,
        config,
        enabled: current.enabled,
        nextFireAt,
        now,
        actor: actorValue(runtime, actor),
        revision,
      });
      if (changed === 0) {
        const latest = await runtime.store.findRoot(tx, id);
        if (latest === null) throw notFound(id);
        throw new RevisionConflictError(latest.revision);
      }
    });
  } catch (error) {
    if (isUniqueViolation(error) && normalized.name !== undefined) {
      throw new NameConflictError(normalized.name);
    }
    throw error;
  }
  return { id, revision: revision + 1 };
}

async function setTriggerEnabled(
  runtime: TriggerRuntime,
  id: string,
  revision: number,
  enabled: unknown,
  actor: string | undefined,
): Promise<{ id: string; revision: number }> {
  const enabledValue = ensureBoolean(enabled, "enabled");
  const now = runtime.deps.clock.now();
  await runtime.deps.db.transaction(async (tx) => {
    const current = await runtime.store.findRoot(tx, id, true);
    if (current === null) throw notFound(id);
    if (current.revision !== revision) throw new RevisionConflictError(current.revision);
    let nextFireAt: Date | null = null;
    if (enabledValue) {
      nextFireAt = nextTriggerAt(current.config, now);
      if (nextFireAt === null) throw new InvalidStateError("no_future_occurrence");
    }
    const changed = await runtime.store.setEnabled(tx, {
      id,
      revision,
      enabled: enabledValue,
      nextFireAt,
      now,
      actor: actorValue(runtime, actor),
    });
    if (changed === 0) {
      const latest = await runtime.store.findRoot(tx, id);
      if (latest === null) throw notFound(id);
      throw new RevisionConflictError(latest.revision);
    }
  });
  return { id, revision: revision + 1 };
}

async function deleteTrigger(
  runtime: TriggerRuntime,
  id: string,
  revision: number,
): Promise<void> {
  const current = await runtime.store.findRoot(runtime.deps.db, id);
  if (current === null) throw notFound(id);
  if (current.revision !== revision) throw new RevisionConflictError(current.revision);
  const references = await runtime.deps.references.active("trigger", id);
  if (references.length > 0) {
    throw new ReferencedError({ type: "trigger", id, name: current.name }, references);
  }
  try {
    await runtime.deps.db.transaction(async (tx) => {
      const changed = await runtime.store.deleteRoot(tx, id, revision);
      if (changed === 0) {
        const latest = await runtime.store.findRoot(tx, id);
        if (latest === null) throw notFound(id);
        throw new RevisionConflictError(latest.revision);
      }
    });
  } catch (error) {
    if (isReferenceViolation(error)) {
      const latest = await runtime.deps.references.active("trigger", id);
      throw new ReferencedError({ type: "trigger", id, name: current.name }, latest);
    }
    throw error;
  }
}

async function fireTrigger(
  runtime: TriggerRuntime,
  triggerId: string,
  now: Date,
): Promise<void> {
  await runtime.deps.db.transaction(async (tx) => {
    const current = await runtime.store.findRoot(tx, triggerId, true);
    if (current === null || !current.enabled) return;
    const scheduledFor = nowDate(current);
    if (scheduledFor === null || scheduledFor.getTime() > now.getTime()) return;
    const next = nextTriggerAt(current.config, now);
    await runtime.store.insertOccurrence(tx, {
      id: runtime.deps.ids.next(),
      triggerId: current.id,
      scheduledFor,
      timezone: current.config.timezone,
      now,
    });
    await runtime.store.advanceSchedule(tx, {
      id: current.id,
      enabled: next !== null,
      nextFireAt: next,
    });
  });
}

async function processDue(runtime: TriggerRuntime): Promise<void> {
  const now = runtime.deps.clock.now();
  const due = await runtime.store.listDue(runtime.deps.db, now, DUE_BATCH_SIZE);
  for (const candidate of due) {
    await fireTrigger(runtime, candidate.id, now);
  }
}

async function skipMissed(runtime: TriggerRuntime): Promise<void> {
  const now = runtime.deps.clock.now();
  const overdue = await runtime.store.listOverdue(runtime.deps.db, now);
  for (const candidate of overdue) {
    await runtime.deps.db.transaction(async (tx) => {
      const current = await runtime.store.findRoot(tx, candidate.id, true);
      if (current === null) return;
      const scheduled = nowDate(current);
      if (scheduled === null || scheduled.getTime() > now.getTime()) return;
      const next = current.enabled ? nextTriggerAt(current.config, now) : null;
      await runtime.store.advanceSchedule(tx, {
        id: current.id,
        enabled: next !== null,
        nextFireAt: next,
      });
    });
  }
}

export function createTriggerService(deps: TriggerDeps): TriggerService {
  const runtime: TriggerRuntime = {
    deps,
    store: createTriggerStore(),
    intervalMs: deps.intervalMs ?? 1000,
  };
  let timer: ReturnType<typeof setInterval> | null = null;
  let tickRunning = false;

  async function tick(): Promise<void> {
    if (tickRunning) return;
    tickRunning = true;
    try {
      await processDue(runtime);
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
    create: (input, actor) => createTrigger(runtime, input, actor),
    update: (id, revision, input, actor) =>
      updateTrigger(runtime, id, revision, input, actor),
    setEnabled: (id, revision, enabled, actor) =>
      setTriggerEnabled(runtime, id, revision, enabled, actor),
    delete: (id, revision) => deleteTrigger(runtime, id, revision),
    get: async (id): Promise<Trigger> => {
      const row = await runtime.store.findRoot(runtime.deps.db, id);
      if (row === null) throw notFound(id);
      return toTrigger(row);
    },
    list: async (query: TriggerQuery): Promise<Page<Trigger>> => {
      const { rows, total } = await runtime.store.listRoots(runtime.deps.db, query);
      return {
        items: rows.map(toTrigger),
        total,
        limit: query.page.limit,
        offset: query.page.offset,
      };
    },
    listPendingOccurrences: async ({ limit }): Promise<TriggerOccurrence[]> => {
      const rows = await runtime.store.listPendingOccurrences(runtime.deps.db, limit);
      return rows.map(toOccurrence);
    },
    markOccurrenceProcessed: async (id): Promise<void> => {
      await runtime.store.markOccurrenceProcessed(
        runtime.deps.db,
        id,
        runtime.deps.clock.now(),
      );
    },
    start: async () => {
      if (timer !== null) return;
      await skipMissed(runtime);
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
