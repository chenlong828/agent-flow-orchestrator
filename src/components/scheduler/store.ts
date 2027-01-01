import type { Db } from "../../core/platform/index.ts";
import { RESUMABLE_EXTERNAL_ERROR_CODES, RESUMABLE_TIMEOUT_CODES } from "./resume-policy.ts";
import type { SkillSet, TaskError, TaskOutcome, TaskSignalBundle, TaskState } from "./types.ts";

export type TaskRow = {
  id: string;
  instance_id: string;
  run_id: string | null;
  client_id: string;
  node_id: string;
  attempt: number;
  state: TaskState;
  prompt: string;
  workspace_path: string;
  task_space_path: string;
  timeout_ms: number;
  skill_set: SkillSet | string;
  skill_set_digest: string;
  result_signal: Record<string, unknown> | string | null;
  resume_session_id: string | null;
  resume_prompt: string | null;
  answered_at: Date | string | null;
  continuation_at: Date | string | null;
  outcome: TaskOutcome | null;
  error: TaskError | string | null;
  not_before: Date | string;
  dispatched_at: Date | string | null;
  cancel_requested_at: Date | string | null;
  pause_requested_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

export type NewTaskRow = {
  id: string;
  instanceId: string;
  runId: string | null;
  nodeId: string;
  prompt: string;
  workspacePath: string;
  taskSpacePath: string;
  timeoutMs: number;
  skillSet: SkillSet;
  skillSetDigest: string;
  signalBundle: TaskSignalBundle | null;
  resumeSessionId: string | null;
  answeredAt: Date | null;
  continuationAt: Date | null;
  notBefore: Date;
  now: Date;
};

export type SettleInput = {
  id: string;
  outcome: TaskOutcome;
  error: TaskError | null;
  now: Date;
};

export type UsageWrite = {
  taskId: string;
  attempt: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  now: Date;
};

const SELECT = `
  select t.id, t.instance_id, t.run_id, i.client_id, t.node_id, t.attempt, t.state, t.prompt,
         t.workspace_path, t.task_space_path, t.timeout_ms, t.skill_set, t.skill_set_digest,
         t.result_signal, t.resume_session_id, t.resume_prompt, t.answered_at, t.continuation_at,
         t.outcome, t.error, t.not_before,
         t.dispatched_at, t.cancel_requested_at, t.pause_requested_at, t.finished_at,
         t.created_at, t.updated_at
    from task t join instance i on i.id = t.instance_id`;

async function insertTask(tx: Db, row: NewTaskRow): Promise<void> {
  await tx.query(
    `insert into task
       (id, instance_id, run_id, node_id, attempt, state, prompt, workspace_path, task_space_path,
        timeout_ms, skill_set, skill_set_digest, result_signal, resume_session_id,
        answered_at, continuation_at, not_before, created_at, updated_at)
     values ($1, $2, $3, $4, 1, 'queued', $5, $6, $7, $8, $9::jsonb, $10, $11::jsonb, $12, $13, $14, $15, $16, $16)`,
    [
      row.id,
      row.instanceId,
      row.runId,
      row.nodeId,
      row.prompt,
      row.workspacePath,
      row.taskSpacePath,
      row.timeoutMs,
      row.skillSet,
      row.skillSetDigest,
      row.signalBundle,
      row.resumeSessionId,
      row.answeredAt,
      row.continuationAt,
      row.notBefore,
      row.now,
    ],
  );
}

async function markDispatched(tx: Db, ids: string[], clientId: string, now: Date): Promise<void> {
  for (const id of ids) {
    const updated = await tx.one<{ attempt: number; resume_prompt: string | null }>(
      `update task
          set state = 'dispatched', dispatched_at = $2, updated_at = $2, cancel_requested_at = null
        where id = $1 and state = 'queued'
        returning attempt, resume_prompt`,
      [id, now],
    );
    if (updated === null) continue;
    await tx.query(
      `insert into task_attempt (task_id, attempt, client_id, dispatched_at, resume_prompt)
       values ($1, $2, $3, $4, $5)
       on conflict (task_id, attempt) do update
         set client_id = excluded.client_id,
             dispatched_at = excluded.dispatched_at,
             resume_prompt = excluded.resume_prompt`,
      [id, updated.attempt, clientId, now, updated.resume_prompt],
    );
  }
}

async function markResent(tx: Db, ids: string[], clientId: string, now: Date): Promise<void> {
  for (const id of ids) {
    const updated = await tx.one<{ attempt: number; resume_prompt: string | null }>(
      `update task set updated_at = $2 where id = $1 and state = 'dispatched'
       returning attempt, resume_prompt`,
      [id, now],
    );
    if (updated === null) continue;
    await tx.query(
      `insert into task_attempt (task_id, attempt, client_id, dispatched_at, resume_prompt)
       values ($1, $2, $3, $4, $5)
       on conflict (task_id, attempt) do update set client_id = excluded.client_id`,
      [id, updated.attempt, clientId, now, updated.resume_prompt],
    );
  }
}

async function writeUsage(tx: Db, input: UsageWrite): Promise<void> {
  await tx.query(
    `insert into task_usage
       (task_id, attempt, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens, total_tokens, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $8)
     on conflict (task_id, attempt) do update
       set input_tokens = excluded.input_tokens,
           output_tokens = excluded.output_tokens,
           cache_read_tokens = excluded.cache_read_tokens,
           cache_write_tokens = excluded.cache_write_tokens,
           total_tokens = excluded.total_tokens,
           updated_at = excluded.updated_at`,
    [
      input.taskId,
      input.attempt,
      input.inputTokens,
      input.outputTokens,
      input.cacheReadTokens,
      input.cacheWriteTokens,
      input.totalTokens,
      input.now,
    ],
  );
}

async function settle(tx: Db, input: SettleInput): Promise<void> {
  const updated = await tx.one<{ attempt: number }>(
    `update task
        set state = 'done', outcome = $2, error = $3::jsonb, finished_at = $4, updated_at = $4
      where id = $1 and state <> 'done'
      returning attempt`,
    [input.id, input.outcome, input.error, input.now],
  );
  if (updated === null) return;
  await tx.query(
    `update task_attempt set settled_at = $3, outcome = $4 where task_id = $1 and attempt = $2`,
    [input.id, updated.attempt, input.now, input.outcome],
  );
}

export type SchedulerStore = ReturnType<typeof createSchedulerStore>;

function createTaskReads(db: Db) {
  return {
    findById: (id: string) => db.one<TaskRow>(`${SELECT} where t.id = $1`, [id]),

    findAttempt: (taskId: string, attempt: number) =>
      db.one<{ settled_at: Date | string | null }>(
        `select settled_at from task_attempt where task_id = $1 and attempt = $2`,
        [taskId, attempt],
      ),

    listDispatched: () =>
      db.query<TaskRow>(`${SELECT} where t.state = 'dispatched' order by t.dispatched_at asc, t.id asc`),

    listDispatchedForClient: (clientId: string) =>
      db.query<TaskRow>(
        `${SELECT} where t.state = 'dispatched' and i.client_id = $1
          order by t.dispatched_at asc, t.id asc`,
        [clientId],
      ),

    listQueuedForClient: (clientId: string, now: Date) =>
      db.query<TaskRow>(
        `${SELECT} where t.state = 'queued' and i.client_id = $1
            and i.state = 'active' and t.not_before <= $2
          order by
            case when t.answered_at is not null then 0 else 1 end,
            t.answered_at asc nulls last,
            case when t.continuation_at is not null then 0 else 1 end,
            t.continuation_at desc nulls last,
            t.created_at asc, t.id asc`,
        [clientId, now],
      ),

    findByIdIn: (executor: Db, id: string) =>
      executor.one<TaskRow>(`${SELECT} where t.id = $1`, [id]),

    hasDispatchedDigestConflict: async (instanceId: string, digest: string): Promise<boolean> => {
      const row = await db.one<{ id: string }>(
        `select id from task
          where instance_id = $1 and state = 'dispatched' and skill_set_digest <> $2 limit 1`,
        [instanceId, digest],
      );
      return row !== null;
    },

    cancelTargets: (clientId: string) =>
      db.query<{ taskId: string; instanceId: string }>(
        `select t.id as "taskId", t.instance_id as "instanceId"
           from task t join instance i on i.id = t.instance_id
          where t.state = 'dispatched' and t.cancel_requested_at is not null and i.client_id = $1
          order by t.id asc`,
        [clientId],
      ),

    /** 提示词历史只读：按 run 归属与节点过滤，重叠 run 不串数据。 */
    listByRunNode: (runId: string, nodeId: string) =>
      db.query<TaskRow>(
        `${SELECT} where t.run_id = $1 and t.node_id = $2
          order by t.created_at asc, t.id asc`,
        [runId, nodeId],
      ),
  };
}

function createTaskWrites(db: Db) {
  return {
    insertTasks: async (tx: Db, rows: NewTaskRow[]): Promise<void> => {
      for (const row of rows) await insertTask(tx, row);
    },
    markDispatched,
    markResent,
    settle,
    writeUsage,

    requeue: (tx: Db, id: string, now: Date, notBefore: Date) =>
      tx.query(
        `update task
            set state = 'queued', attempt = attempt + 1, dispatched_at = null,
                cancel_requested_at = null, not_before = $2, updated_at = $3
          where id = $1 and state = 'dispatched'`,
        [id, notBefore, now],
      ),
  };
}

/** 人工续跑与工作区失败的结算。 */
function createTaskRecoveryWrites() {
  return {
    /**
     * 人工续跑：只允许把满足可续跑资格的 done 任务重开为下一 attempt。
     * 资格：timeout 类失败、清单内外部码（class=runtime）失败，或人工暂停的 cancelled（pause_requested_at 非空）。
     */
    reopen: async (
      tx: Db,
      id: string,
      input: {
        resumeSessionId: string;
        resumePrompt: string | null;
        answeredAt: Date;
        runId?: string;
        now: Date;
      },
    ): Promise<number | null> => {
      const row = await tx.one<{ attempt: number }>(
        `update task
            set state = 'queued', attempt = attempt + 1, resume_session_id = $2,
                resume_prompt = $3,
                outcome = null, error = null, finished_at = null,
                dispatched_at = null, cancel_requested_at = null, pause_requested_at = null,
                answered_at = $4, continuation_at = null,
                run_id = coalesce(run_id, $5),
                not_before = $6, updated_at = $6
          where id = $1 and state = 'done'
            and (
              (
                outcome = 'failed'
                and (
                  error->>'class' = 'timeout'
                  or error->>'code' = any($7::text[])
                  or (error->>'class' = 'runtime' and error->>'code' = any($8::text[]))
                )
              )
              or (outcome = 'cancelled' and pause_requested_at is not null)
            )
          returning attempt`,
        [
          id,
          input.resumeSessionId,
          input.resumePrompt,
          input.answeredAt,
          input.runId ?? null,
          input.now,
          [...RESUMABLE_TIMEOUT_CODES],
          [...RESUMABLE_EXTERNAL_ERROR_CODES],
        ],
      );
      return row?.attempt ?? null;
    },

    settleQueuedByInstance: async (
      tx: Db,
      instanceId: string,
      runId: string | null,
      now: Date,
    ): Promise<number> => {
      const rows = await tx.query<{ id: string }>(
        `update task
            set state = 'done', outcome = 'failed',
                error = '{"class":"workspace","code":"instance_unavailable","message":"实例不可用"}'::jsonb,
                finished_at = $2, updated_at = $2
          where instance_id = $1 and state in ('queued', 'dispatched')
            and ($3::uuid is null or run_id = $3::uuid)
          returning id`,
        [instanceId, now, runId],
      );
      return rows.length;
    },
  };
}

/** 任务级与实例级取消的写入。 */
function createTaskCancelWrites() {
  return {
    cancelQueuedByInstances: async (tx: Db, instanceIds: string[], now: Date): Promise<number> => {
      if (instanceIds.length === 0) return 0;
      const rows = await tx.query<{ id: string }>(
        `update task
            set state = 'done', outcome = 'cancelled', finished_at = $2, updated_at = $2
          where instance_id = any($1::uuid[]) and state = 'queued'
          returning id`,
        [instanceIds, now],
      );
      return rows.length;
    },

    requestCancelDispatched: async (tx: Db, instanceIds: string[], now: Date): Promise<number> => {
      if (instanceIds.length === 0) return 0;
      const rows = await tx.query<{ id: string }>(
        `update task
            set cancel_requested_at = coalesce(cancel_requested_at, $2), updated_at = $2
          where instance_id = any($1::uuid[]) and state = 'dispatched'
          returning id`,
        [instanceIds, now],
      );
      return rows.length;
    },

    cancelQueuedByTaskIds: async (tx: Db, taskIds: string[], now: Date): Promise<number> => {
      if (taskIds.length === 0) return 0;
      const rows = await tx.query<{ id: string }>(
        `update task
            set state = 'done', outcome = 'cancelled', pause_requested_at = null,
                finished_at = $2, updated_at = $2
          where id = any($1::uuid[]) and state = 'queued'
          returning id`,
        [taskIds, now],
      );
      return rows.length;
    },

    requestCancelDispatchedByTaskIds: async (tx: Db, taskIds: string[], now: Date): Promise<number> => {
      if (taskIds.length === 0) return 0;
      const rows = await tx.query<{ id: string }>(
        `update task
            set cancel_requested_at = coalesce(cancel_requested_at, $2),
                pause_requested_at = null, updated_at = $2
          where id = any($1::uuid[]) and state = 'dispatched'
          returning id`,
        [taskIds, now],
      );
      return rows.length;
    },

    /** 彻底终止覆盖暂停意图：已结算的暂停任务也要清掉暂停标记，之后不可因暂停标记重开。 */
    clearPauseRequestedByTaskIds: async (tx: Db, taskIds: string[], now: Date): Promise<number> => {
      if (taskIds.length === 0) return 0;
      const rows = await tx.query<{ id: string }>(
        `update task
            set pause_requested_at = null, updated_at = $2
          where id = any($1::uuid[]) and state = 'done' and pause_requested_at is not null
          returning id`,
        [taskIds, now],
      );
      return rows.length;
    },
  };
}

/** 人工暂停：queued 直接结算为 cancelled 并打暂停标记；dispatched 打取消+暂停标记等待结算。 */
function createTaskPauseWrites() {
  return {
    pauseQueuedByTaskIds: async (tx: Db, taskIds: string[], now: Date): Promise<number> => {
      if (taskIds.length === 0) return 0;
      const rows = await tx.query<{ id: string }>(
        `update task
            set state = 'done', outcome = 'cancelled',
                error = '{"class":"cancelled","code":"manual_pause","message":"人工暂停"}'::jsonb,
                pause_requested_at = coalesce(pause_requested_at, $2),
                finished_at = coalesce(finished_at, $2),
                updated_at = $2
          where id = any($1::uuid[]) and state = 'queued'
          returning id`,
        [taskIds, now],
      );
      return rows.length;
    },

    pauseDispatchedByTaskIds: async (tx: Db, taskIds: string[], now: Date): Promise<number> => {
      if (taskIds.length === 0) return 0;
      const rows = await tx.query<{ id: string }>(
        `update task
            set cancel_requested_at = coalesce(cancel_requested_at, $2),
                pause_requested_at = coalesce(pause_requested_at, $2),
                updated_at = $2
          where id = any($1::uuid[]) and state = 'dispatched'
          returning id`,
        [taskIds, now],
      );
      return rows.length;
    },
  };
}

export function createSchedulerStore(db: Db) {
  return {
    ...createTaskReads(db),
    ...createTaskWrites(db),
    ...createTaskRecoveryWrites(),
    ...createTaskCancelWrites(),
    ...createTaskPauseWrites(),
  };
}
