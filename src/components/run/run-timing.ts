import type {
  RunNodeRow,
  RunRow,
  RunTiming,
  RunTimingAttemptRow,
  RunTimingTaskRow,
} from "./types.ts";

/** 视为「节点曾派发/执行」的节点状态：这些状态但没有可归属 task 时按历史证据缺失处理。 */
const EXECUTED_NODE_STATES = new Set([
  "dispatched",
  "waiting_confirm",
  "waiting_resume",
  "succeeded",
  "rejected",
  "failed",
]);

type VisitAssignment = {
  tasks: RunTimingTaskRow[];
  anchorMissing: boolean;
};

type AttemptsByTask = Map<string, RunTimingAttemptRow[]>;

function timeOf(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function errorCodeOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const code = (parsed as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** jsonb pending_answer 只要不是 null/空即表示确认点答复已冻结、等待执行位。 */
function hasPendingAnswer(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "" || trimmed === "null") return false;
    try {
      return JSON.parse(trimmed) !== null;
    } catch {
      return true;
    }
  }
  return true;
}

function compareTask(left: RunTimingTaskRow, right: RunTimingTaskRow): number {
  const lt = timeOf(left.created_at) ?? Number.MAX_SAFE_INTEGER;
  const rt = timeOf(right.created_at) ?? Number.MAX_SAFE_INTEGER;
  return lt - rt || left.id.localeCompare(right.id);
}

function attemptsOf(byTask: AttemptsByTask, taskId: string): RunTimingAttemptRow[] {
  return [...(byTask.get(taskId) ?? [])].sort((left, right) => left.attempt - right.attempt);
}

function visitKey(nodeId: string, visit: number): string {
  return `${nodeId}\u0000${visit}`;
}

/**
 * visit 归属规则与 `listNodePrompts`/`groupPrompts` 同源：按 visit 升序，
 * 以每个 run_node 行的当前 `task_id` 为锚点，把上一锚点之后、本锚点之前（含）的
 * task 归入该 visit；锚点之后的尾部 task 归最后一轮；锚点 task 缺失时标记不完整。
 */
function assignVisits(
  nodes: RunNodeRow[],
  tasks: RunTimingTaskRow[],
): Map<string, VisitAssignment> {
  const assignments = new Map<string, VisitAssignment>();
  const nodeIds = new Set(nodes.map((node) => node.node_id));
  for (const nodeId of nodeIds) {
    const rows = nodes
      .filter((node) => node.node_id === nodeId)
      .sort((left, right) => left.visit - right.visit);
    const nodeTasks = tasks
      .filter((task) => task.node_id === nodeId)
      .sort(compareTask);
    let cursor = 0;
    let lastVisit: number | null = null;
    for (const row of rows) {
      const key = visitKey(row.node_id, row.visit);
      const entry: VisitAssignment = { tasks: [], anchorMissing: false };
      assignments.set(key, entry);
      lastVisit = row.visit;
      if (row.task_id === null) continue;
      const anchor = nodeTasks.findIndex((task) => task.id === row.task_id);
      if (anchor < cursor) {
        if (anchor === -1) entry.anchorMissing = true;
        continue;
      }
      for (let index = cursor; index <= anchor; index += 1) {
        const task = nodeTasks[index];
        if (task !== undefined) entry.tasks.push(task);
      }
      cursor = anchor + 1;
    }
    if (lastVisit !== null && cursor < nodeTasks.length) {
      const entry = assignments.get(visitKey(nodeId, lastVisit));
      if (entry !== undefined) {
        for (let index = cursor; index < nodeTasks.length; index += 1) {
          const task = nodeTasks[index];
          if (task !== undefined) entry.tasks.push(task);
        }
      }
    }
  }
  return assignments;
}

function durationOf(run: RunRow, nowMs: number): number {
  const createdAt = timeOf(run.created_at);
  const finishedAt = timeOf(run.finished_at);
  const end = run.state === "done" ? finishedAt ?? nowMs : nowMs;
  if (createdAt === null) return 0;
  return Math.round(Math.max(0, end - createdAt));
}

/** 智能体运行：归属该 run 的全部 task 的 task_attempt 区间累计；证据不完整返回 null。 */
function agentRunOf(
  nodes: RunNodeRow[],
  tasks: RunTimingTaskRow[],
  attemptsByTask: AttemptsByTask,
  assignments: Map<string, VisitAssignment>,
  nowMs: number,
): number | null {
  let total = 0;
  let incomplete = false;
  for (const task of tasks) {
    const attempts = attemptsOf(attemptsByTask, task.id);
    const currentAttempt = task.attempt;
    let hasCurrentAttempt = false;
    for (const attempt of attempts) {
      if (attempt.attempt === currentAttempt) hasCurrentAttempt = true;
      const dispatchedAt = timeOf(attempt.dispatched_at);
      const settledAt = timeOf(attempt.settled_at);
      if (settledAt !== null) {
        if (dispatchedAt === null) {
          incomplete = true;
          continue;
        }
        total += Math.max(0, settledAt - dispatchedAt);
        continue;
      }
      if (attempt.attempt === currentAttempt && task.state === "dispatched") {
        if (dispatchedAt === null) {
          incomplete = true;
          continue;
        }
        total += Math.max(0, nowMs - dispatchedAt);
        continue;
      }
      // 非当前 attempt 且未结算、或已关闭 attempt 无 settled_at（如 requeue）→ 证据不完整。
      incomplete = true;
    }
    if (task.state === "dispatched" && !hasCurrentAttempt) incomplete = true;
  }
  for (const node of nodes) {
    if (node.node_type === "confirm") continue;
    const showsExecution = EXECUTED_NODE_STATES.has(node.state)
      || (node.dispatched_at !== null && node.dispatched_at !== undefined)
      || (node.task_id !== null && node.task_id !== undefined);
    if (!showsExecution) continue;
    const assignment = assignments.get(visitKey(node.node_id, node.visit));
    if (
      assignment === undefined
      || assignment.anchorMissing
      || assignment.tasks.length === 0
    ) {
      incomplete = true;
    }
  }
  if (incomplete) return null;
  return Math.round(total);
}

/** 人工确认/等待：confirm 节点人工等待 + 执行中确认点等待 + 超时等待继续 + 进行中等待。 */
function humanWaitOf(
  run: RunRow,
  nodes: RunNodeRow[],
  tasks: RunTimingTaskRow[],
  attemptsByTask: AttemptsByTask,
  assignments: Map<string, VisitAssignment>,
  nowMs: number,
): number | null {
  let total = 0;
  let incomplete = false;
  for (const node of nodes) {
    const assignment = assignments.get(visitKey(node.node_id, node.visit));
    const visitTasks = assignment?.tasks ?? [];

    if (node.node_type === "confirm") {
      // auto_confirm=true 自动通过不计人工等待；queued 为回退预建、未实际到达的 future 行。
      if (run.auto_confirm) continue;
      if (node.state === "queued") continue;
      const created = timeOf(node.created_at);
      if (created === null) {
        incomplete = true;
        continue;
      }
      const finished = timeOf(node.finished_at);
      const waitEnd = finished ?? (node.state === "waiting_confirm" ? nowMs : null);
      if (waitEnd === null) continue;
      let prevFinish: number | null = null;
      for (const other of nodes) {
        if (other === node) continue;
        const otherFinished = timeOf(other.finished_at);
        if (
          otherFinished !== null
          && otherFinished <= waitEnd
          && (prevFinish === null || otherFinished > prevFinish)
        ) {
          prevFinish = otherFinished;
        }
      }
      // 回退重入时 created_at 是预建时刻，用其它已完成节点的最晚 finished_at 修正实际等待起点。
      const waitStart = Math.max(created, prevFinish ?? created);
      total += Math.max(0, waitEnd - waitStart);
      continue;
    }

    // 同一 visit 内相邻 task：上次 task 结束 → 下次 task 的人工决策时刻（确认点续跑）。
    for (let index = 1; index < visitTasks.length; index += 1) {
      const prev = visitTasks[index - 1];
      const next = visitTasks[index];
      if (prev === undefined || next === undefined) continue;
      const prevFinished = timeOf(prev.finished_at);
      const nextAnswered = timeOf(next.answered_at);
      if (prevFinished === null || nextAnswered === null) {
        incomplete = true;
        continue;
      }
      total += Math.max(0, nextAnswered - prevFinished);
    }

    const lastTask = visitTasks.at(-1) ?? null;
    const lastTaskFinished = lastTask === null ? null : timeOf(lastTask.finished_at);

    if (node.state === "waiting_resume" && lastTask === null) incomplete = true;
    if (node.state === "waiting_confirm") {
      if (lastTaskFinished === null) incomplete = true;
      else total += Math.max(0, nowMs - lastTaskFinished);
    }
    if (node.state === "failed" && errorCodeOf(node.error) === "cancelled") {
      const nodeFinished = timeOf(node.finished_at);
      if (lastTaskFinished !== null && nodeFinished !== null) {
        total += Math.max(0, nodeFinished - lastTaskFinished);
      }
    }

    // 超时等待继续：按 visit 内每个 task 的 attempt 还原等待区间。
    for (const task of visitTasks) {
      const attempts = attemptsOf(attemptsByTask, task.id);
      const currentAttempt = task.attempt;
      const settledPrior = attempts.filter(
        (attempt) => attempt.attempt < currentAttempt && timeOf(attempt.settled_at) !== null,
      );
      if (settledPrior.length >= 2) {
        incomplete = true;
        continue;
      }
      if (currentAttempt >= 2 && settledPrior.length === 1) {
        const prior = settledPrior[0];
        const priorSettled = prior === undefined ? null : timeOf(prior.settled_at);
        const answered = timeOf(task.answered_at);
        if (priorSettled === null || answered === null) incomplete = true;
        else total += Math.max(0, answered - priorSettled);
      }
      if (node.state === "waiting_resume" && task === lastTask) {
        const settledAttempt = attempts
          .filter((attempt) => timeOf(attempt.settled_at) !== null)
          .at(-1);
        const settledAt = settledAttempt === undefined ? null : timeOf(settledAttempt.settled_at);
        if (settledAt === null) incomplete = true;
        else total += Math.max(0, nowMs - settledAt);
      }
    }

    // 决策后等待工作区执行位的窗口（run/task 尚未建新 task 或尚未 reopen attempt）：
    // - 确认点答复冻结（pending_answer 非空）：等待截止于 run.answered_at；
    // - 超时续跑决策已入队（node.task_id 非空、pending_answer 已清）：等待截止于 run.answered_at。
    if (node.state === "queued" && run.state === "queued") {
      if (hasPendingAnswer(node.pending_answer)) {
        const answered = timeOf(run.answered_at);
        if (lastTaskFinished === null || answered === null) incomplete = true;
        else total += Math.max(0, answered - lastTaskFinished);
      } else if (node.task_id !== null && node.task_id !== undefined) {
        const resumeTask = visitTasks.find((task) => task.id === node.task_id) ?? lastTask;
        if (resumeTask === null) {
          incomplete = true;
        } else {
          const attempts = attemptsOf(attemptsByTask, resumeTask.id);
          const settledAttempt = attempts
            .filter((attempt) => timeOf(attempt.settled_at) !== null)
            .at(-1);
          const settledAt = settledAttempt === undefined
            ? null
            : timeOf(settledAttempt.settled_at);
          const answered = timeOf(run.answered_at);
          if (settledAt === null || answered === null) incomplete = true;
          else total += Math.max(0, answered - settledAt);
        }
      }
    }
  }
  if (incomplete) return null;
  return Math.round(total);
}

/**
 * 单 run 的耗时只读派生（纯函数）：
 * durationMs 必返非负整数；agentRunMs/humanWaitMs 证据不足返回 null；
 * otherWaitMs 仅在两者均非 null 时按 max(0, durationMs - agentRunMs - humanWaitMs) 计算。
 */
export function computeRunTiming(input: {
  run: RunRow;
  nodes: RunNodeRow[];
  tasks: RunTimingTaskRow[];
  attempts: RunTimingAttemptRow[];
  now: Date;
}): RunTiming {
  const nowMs = input.now.getTime();
  const attemptsByTask: AttemptsByTask = new Map();
  for (const attempt of input.attempts) {
    const bucket = attemptsByTask.get(attempt.task_id);
    if (bucket === undefined) attemptsByTask.set(attempt.task_id, [attempt]);
    else bucket.push(attempt);
  }
  const durationMs = durationOf(input.run, nowMs);
  const assignments = assignVisits(input.nodes, input.tasks);
  const agentRunMs = agentRunOf(
    input.nodes,
    input.tasks,
    attemptsByTask,
    assignments,
    nowMs,
  );
  const humanWaitMs = humanWaitOf(
    input.run,
    input.nodes,
    input.tasks,
    attemptsByTask,
    assignments,
    nowMs,
  );
  const otherWaitMs = agentRunMs === null || humanWaitMs === null
    ? null
    : Math.round(Math.max(0, durationMs - agentRunMs - humanWaitMs));
  return { durationMs, agentRunMs, humanWaitMs, otherWaitMs };
}
