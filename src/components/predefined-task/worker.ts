import type { Clock, IdGenerator } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type { RunService } from "../run/index.ts";
import type { TriggerService } from "../trigger/index.ts";
import { renderIntentTemplate } from "./macros.ts";
import type { PredefinedTaskStore, TriggerExecutionRow } from "./store.ts";
import { executionErrorOf } from "./validate.ts";

const OCCURRENCE_BATCH = 50;
const START_BATCH = 50;
const TRIGGER_EXECUTION_ACTOR = "trigger";

export type TriggerExecutionWorkerContext = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  store: PredefinedTaskStore;
  trigger: Pick<TriggerService, "listPendingOccurrences" | "markOccurrenceProcessed">;
  run: Pick<RunService, "start">;
};

async function insertOccurrenceExecutions(
  ctx: TriggerExecutionWorkerContext,
  occurrence: {
    id: string;
    triggerId: string;
    scheduledFor: string;
    timezone: string;
  },
): Promise<void> {
  const rows = await ctx.store.listEnabledTriggerTasks(ctx.db, occurrence.triggerId);
  const scheduledFor = new Date(occurrence.scheduledFor);
  for (const row of rows) {
    const intentMarkdown = renderIntentTemplate(row.intent_template, {
      time: scheduledFor,
      timezone: occurrence.timezone,
      workspacePath: row.workspace_path,
    });
    await ctx.store.insertExecution(ctx.db, {
      id: ctx.ids.next(),
      triggerTaskId: row.trigger_task_id,
      triggerId: row.trigger_id,
      predefinedTaskId: row.id,
      triggerOccurrenceId: occurrence.id,
      scheduledFor,
      workflowId: row.workflow_id,
      harnessId: row.harness_id,
      workspacePath: row.workspace_path,
      intentMarkdown,
      now: ctx.clock.now(),
    });
  }
}

async function consumeOccurrences(ctx: TriggerExecutionWorkerContext): Promise<void> {
  const occurrences = await ctx.trigger.listPendingOccurrences({ limit: OCCURRENCE_BATCH });
  for (const occurrence of occurrences) {
    await insertOccurrenceExecutions(ctx, occurrence);
    await ctx.trigger.markOccurrenceProcessed(occurrence.id);
  }
}

async function startRunFromExecution(
  ctx: TriggerExecutionWorkerContext,
  execution: TriggerExecutionRow,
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
      actor: TRIGGER_EXECUTION_ACTOR,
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

async function startPendingExecutions(ctx: TriggerExecutionWorkerContext): Promise<void> {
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

export async function processTriggerExecutionTick(
  ctx: TriggerExecutionWorkerContext,
): Promise<void> {
  await consumeOccurrences(ctx);
  await startPendingExecutions(ctx);
}
