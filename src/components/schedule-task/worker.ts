import type { Clock, IdGenerator } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type { RunService } from "../run/index.ts";
import type { TriggerService } from "../trigger/index.ts";
import { renderIntentTemplate } from "./macros.ts";
import type {
  ScheduledExecutionRow,
  ScheduledTaskStore,
} from "./store.ts";
import { executionErrorOf } from "./validate.ts";

const OCCURRENCE_BATCH = 50;
const START_BATCH = 50;
const SCHEDULE_ACTOR = "schedule";

export type ScheduleWorkerContext = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  store: ScheduledTaskStore;
  trigger: Pick<TriggerService, "listPendingOccurrences" | "markOccurrenceProcessed">;
  run: Pick<RunService, "start">;
};

async function insertOccurrenceExecutions(
  ctx: ScheduleWorkerContext,
  occurrence: {
    id: string;
    triggerId: string;
    scheduledFor: string;
    timezone: string;
  },
): Promise<void> {
  const tasks = await ctx.store.listEnabledTasksByTrigger(ctx.db, occurrence.triggerId);
  const scheduledFor = new Date(occurrence.scheduledFor);
  for (const task of tasks) {
    const intentMarkdown = renderIntentTemplate(task.intent_template, {
      time: scheduledFor,
      timezone: occurrence.timezone,
      workspacePath: task.workspace_path,
    });
    await ctx.store.insertExecution(ctx.db, {
      id: ctx.ids.next(),
      taskId: task.id,
      triggerId: occurrence.triggerId,
      triggerOccurrenceId: occurrence.id,
      scheduledFor,
      workflowId: task.workflow_id,
      harnessId: task.harness_id,
      workspacePath: task.workspace_path,
      intentMarkdown,
      now: ctx.clock.now(),
    });
  }
}

async function consumeOccurrences(ctx: ScheduleWorkerContext): Promise<void> {
  const occurrences = await ctx.trigger.listPendingOccurrences({ limit: OCCURRENCE_BATCH });
  for (const occurrence of occurrences) {
    await insertOccurrenceExecutions(ctx, occurrence);
    await ctx.trigger.markOccurrenceProcessed(occurrence.id);
  }
}

async function startRunFromExecution(
  ctx: ScheduleWorkerContext,
  execution: ScheduledExecutionRow,
): Promise<void> {
  const now = ctx.clock.now();
  const claimed =
    execution.state === "pending"
      ? await ctx.store.claimPending(ctx.db, execution.id, now)
      : await ctx.store.claimRetry(ctx.db, execution.id, execution.attempts, now);
  if (claimed === null) return;
  try {
    const result = await ctx.run.start({
      workflowId: claimed.workflow_id,
      harnessId: claimed.harness_id,
      workspacePath: claimed.workspace_path,
      intentMarkdown: claimed.intent_markdown,
      autoConfirm: false,
      actor: SCHEDULE_ACTOR,
    });
    await ctx.store.markStarted(ctx.db, claimed.id, result.runId, ctx.clock.now());
  } catch (error) {
    await ctx.store.markFailed(
      ctx.db,
      claimed.id,
      executionErrorOf(error),
      ctx.clock.now(),
    );
  }
}

async function startPendingExecutions(ctx: ScheduleWorkerContext): Promise<void> {
  const candidates = await ctx.store.listStartCandidates(ctx.db, START_BATCH);
  for (const execution of candidates) {
    if (execution.state === "starting" && execution.attempts >= 2) {
      await ctx.store.failExhausted(
        ctx.db,
        execution.id,
        { code: "start_unknown", message: "启动结果无法确认" },
        ctx.clock.now(),
      );
      continue;
    }
    await startRunFromExecution(ctx, execution);
  }
}

export async function processScheduleTick(ctx: ScheduleWorkerContext): Promise<void> {
  await consumeOccurrences(ctx);
  await startPendingExecutions(ctx);
}
