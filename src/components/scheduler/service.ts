import {
  TaskNotFoundError,
  ValidationError,
  toIso,
  toIsoOrNull,
} from "../../core/kernel/index.ts";
import { createCancelHandler, createTaskCancelHandler, createTaskPauseHandler } from "./control.ts";
import type { SchedulerDeps } from "./deps.ts";
import { createEnqueueHandler } from "./enqueue.ts";
import { snapshot } from "./mappers.ts";
import { createPollHandler } from "./poll.ts";
import { createPresenceTracker } from "./presence.ts";
import { createResultHandler } from "./result.ts";
import { createResumeHandler } from "./resume.ts";
import { createSchedulerStore, type TaskRow } from "./store.ts";
import { createWaiters } from "./waiters.ts";
import { ensureClientId, ensureUuid } from "./validate.ts";
import type {
  SchedulerPresenceRead,
  SchedulerPromptRead,
  SchedulerService,
  TaskPromptView,
  TaskSnapshot,
} from "./types.ts";

export type { SchedulerDeps } from "./deps.ts";

export type SchedulerHandle = SchedulerService & SchedulerPresenceRead & SchedulerPromptRead;

function promptView(row: TaskRow): TaskPromptView {
  return {
    taskId: row.id,
    attempt: row.attempt,
    state: row.state,
    prompt: row.prompt,
    resumePrompt: row.resume_prompt,
    createdAt: toIso(row.created_at),
    dispatchedAt: toIsoOrNull(row.dispatched_at),
    finishedAt: toIsoOrNull(row.finished_at),
  };
}

export function createScheduler(deps: SchedulerDeps): SchedulerHandle {
  const store = createSchedulerStore(deps.db);
  const waiters = createWaiters();
  const tracker = createPresenceTracker(waiters, deps.clock);

  return {
    enqueue: createEnqueueHandler(deps, store, waiters.notifyAll),
    notifyClient: (clientId: string) => waiters.notify(ensureClientId(clientId)),
    poll: createPollHandler(deps, store, tracker, waiters),
    acceptResult: createResultHandler(deps, store, waiters.notify),
    resumeTask: createResumeHandler(deps, store, waiters.notify),
    requestStop: async (clientId) => tracker.requestStop(ensureClientId(clientId)),
    cancelInstances: createCancelHandler(deps, store, waiters.notifyAll),
    cancelTasks: createTaskCancelHandler(deps, store, waiters.notifyAll),
    pauseTasks: createTaskPauseHandler(deps, store, waiters.notifyAll),
    inspect: async (taskId): Promise<TaskSnapshot> => {
      const row = await store.findById(ensureUuid(taskId, "taskId"));
      if (row === null) throw new TaskNotFoundError(taskId);
      return snapshot(row);
    },
    presence: async (clientIds) => {
      if (!Array.isArray(clientIds)) throw new ValidationError("clientIds", "必须是数组");
      return tracker.views(clientIds);
    },
    listTaskPrompts: async (input) => {
      const runId = ensureUuid(input.runId, "runId");
      if (
        typeof input.nodeId !== "string"
        || input.nodeId.trim() === ""
        || input.nodeId.length > 200
      ) {
        throw new ValidationError("nodeId", "长度必须是 1–200");
      }
      const rows = await store.listByRunNode(runId, input.nodeId);
      return rows.map(promptView);
    },
  };
}
