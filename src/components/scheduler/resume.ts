import {
  InvalidStateError,
  TaskNotFoundError,
  ValidationError,
} from "../../core/kernel/index.ts";
import type { SchedulerDeps } from "./deps.ts";
import { snapshot } from "./mappers.ts";
import type { SchedulerStore, TaskRow } from "./store.ts";
import type { ResumeTaskOptions, TaskSnapshot } from "./types.ts";
import { ensureClientId, ensureUuid, normalizeResumePrompt } from "./validate.ts";

function ensureSessionId(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 200) {
    throw new ValidationError("resumeSessionId", "长度必须是 1–200");
  }
  return value;
}

type ResumeState =
  | { kind: "already"; row: TaskRow }
  | { kind: "open"; row: TaskRow };

function resumeState(
  row: TaskRow | null,
  client: string,
  id: string,
  sessionId: string,
): ResumeState {
  if (row === null || row.client_id !== client) throw new TaskNotFoundError(id);
  if (row.state === "queued" || row.state === "dispatched") {
    if (row.resume_session_id === sessionId) return { kind: "already", row };
    throw new InvalidStateError("task_not_resumable");
  }
  return { kind: "open", row };
}

function isResumedRow(row: TaskRow | null, sessionId: string): row is TaskRow {
  return (
    row !== null
    && (row.state === "queued" || row.state === "dispatched")
    && row.resume_session_id === sessionId
  );
}

function readTask(
  store: SchedulerStore,
  id: string,
  tx: ResumeTaskOptions["tx"],
): Promise<TaskRow | null> {
  return tx === undefined ? store.findById(id) : store.findByIdIn(tx, id);
}

function reopenTask(
  deps: SchedulerDeps,
  store: SchedulerStore,
  id: string,
  sessionId: string,
  resumePrompt: string | null,
  options: ResumeTaskOptions,
): Promise<number | null> {
  const now = deps.clock.now();
  const write = (tx: NonNullable<ResumeTaskOptions["tx"]>) =>
    store.reopen(tx, id, {
      resumeSessionId: sessionId,
      resumePrompt,
      answeredAt: options.answeredAt ?? now,
      ...(options.runId === undefined ? {} : { runId: options.runId }),
      now,
    });
  return options.tx === undefined ? deps.db.transaction(write) : write(options.tx);
}

/** 人工续跑：把 done(timeout) 的同一 task 重开为下一 attempt。 */
export function createResumeHandler(
  deps: SchedulerDeps,
  store: SchedulerStore,
  notify: (clientId: string) => void,
) {
  return async function resumeTask(
    clientId: string,
    taskId: string,
    resumeSessionId: string,
    options: ResumeTaskOptions = {},
  ): Promise<TaskSnapshot> {
    const client = ensureClientId(clientId);
    const id = ensureUuid(taskId, "taskId");
    const sessionId = ensureSessionId(resumeSessionId);
    // 校验先于幂等/状态判断：非法提示词在已排队/已派发任务上也必须拒绝。
    const resumePrompt = normalizeResumePrompt(options.resumePrompt);

    const found = resumeState(await readTask(store, id, options.tx), client, id, sessionId);
    if (found.kind === "already") return snapshot(found.row);

    const attempt = await reopenTask(
      deps,
      store,
      id,
      sessionId,
      resumePrompt ?? null,
      options,
    );
    if (attempt === null) {
      const fresh = await readTask(store, id, options.tx);
      if (fresh === null) throw new TaskNotFoundError(id);
      if (!isResumedRow(fresh, sessionId)) throw new InvalidStateError("task_not_resumable");
      return snapshot(fresh);
    }

    if (options.tx === undefined) notify(client);
    const fresh = await readTask(store, id, options.tx);
    if (fresh === null) throw new TaskNotFoundError(id);
    return snapshot(fresh);
  };
}
