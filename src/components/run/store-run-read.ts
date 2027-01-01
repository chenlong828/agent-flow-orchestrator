import { escapeLike } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type {
  RunInitiatorRow,
  RunNodeRow,
  RunRow,
  RunTimingAttemptRow,
  RunTimingTaskRow,
} from "./types.ts";
import {
  NODE_COLUMNS,
  RUN_COLUMNS,
  type RunListQuery,
  type RunRowList,
} from "./store-types.ts";

/** 分页运行列表：工作区/状态/可见性/提示词/创建时间段过滤；queue 排序按真实执行顺序。 */
async function listRuns(db: Db, query: RunListQuery): Promise<RunRowList> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.workflowId !== undefined) {
    params.push(query.workflowId);
    where.push(`workflow_ref_id = $${params.length}`);
  }
  if (query.states !== undefined && query.states.length > 0) {
    params.push(query.states);
    where.push(`state = any($${params.length}::text[])`);
  }
  if (query.clientId !== undefined) {
    params.push(query.clientId);
    where.push(`client_id = $${params.length}`);
  }
  if (query.workspacePath !== undefined) {
    params.push(query.workspacePath);
    where.push(`workspace_path = $${params.length}`);
  }
  if (query.q !== undefined) {
    params.push(`%${escapeLike(query.q)}%`);
    where.push(`intent_markdown ilike $${params.length} escape '\\'`);
  }
  if (query.createdFrom !== undefined) {
    params.push(query.createdFrom);
    where.push(`created_at >= $${params.length}::timestamptz`);
  }
  if (query.createdTo !== undefined) {
    params.push(query.createdTo);
    where.push(`created_at <= $${params.length}::timestamptz`);
  }
  if (query.hidden === "visible") {
    where.push(`hidden = false`);
  } else if (query.hidden === "hidden") {
    where.push(`hidden = true`);
  }
  const clause = where.length === 0 ? "" : `where ${where.join(" and ")}`;
  const order = query.sort === "queue"
    ? `order by case when state = 'running' then 0 else 1 end,
                (answered_at is null), answered_at asc nulls last,
                (continuation_at is null), continuation_at desc nulls last,
                queued_at asc nulls last, id asc`
    : `order by created_at desc, id desc`;
  const countRow = await db.one<{ total: number }>(
    `select count(*)::int as total from workflow_run ${clause}`,
    params,
  );
  const rows = await db.query<RunRow>(
    `select ${RUN_COLUMNS} from workflow_run ${clause}
      ${order} limit $${params.length + 1} offset $${params.length + 2}`,
    [...params, query.limit, query.offset],
  );
  return { rows, total: countRow?.total ?? 0 };
}

/**
 * 批量读取运行发起方的触发器来源：每个 run 至多一条（多个关联时按 started_at desc, id desc 取最近）。
 * 触发器/预定义任务名称取当前值；定义缺失或被清理时只返回 id/为空名称。
 */
async function listRunInitiators(db: Db, runIds: string[]): Promise<RunInitiatorRow[]> {
  if (runIds.length === 0) return [];
  return db.query<RunInitiatorRow>(
    `select distinct on (te.run_id)
        te.run_id, te.trigger_id, td.name as trigger_name,
        te.predefined_task_id, pt.name as predefined_task_name
       from trigger_execution te
       left join trigger_definition td on td.id = te.trigger_id
       left join predefined_task pt on pt.id = te.predefined_task_id
      where te.run_id = any($1::uuid[])
      order by te.run_id, te.started_at desc nulls last, te.id desc`,
    [runIds],
  );
}

/** 列表中断原因批量读取：仅 waiting_resume 的 run 取当前节点 interrupt_kind，缺失回退 timeout。 */
async function listRunInterruptKinds(
  db: Db,
  runIds: string[],
): Promise<{ run_id: string; interrupt_kind: string | null }[]> {
  if (runIds.length === 0) return [];
  return db.query<{ run_id: string; interrupt_kind: string | null }>(
    `select distinct on (r.id) r.id as run_id, n.interrupt_kind
       from workflow_run r
       left join run_node n
         on n.run_id = r.id
        and n.node_id = r.current_node_id
        and n.visit = (
          select max(n2.visit)
            from run_node n2
           where n2.run_id = r.id and n2.node_id = r.current_node_id
        )
      where r.id = any($1::uuid[]) and r.state = 'waiting_resume'
      order by r.id`,
    [runIds],
  );
}

/** 耗时派生：按当前页 runIds 批量读取全部 run_node 行（与列表查询次数无关）。 */
async function listRunTimingNodes(db: Db, runIds: string[]): Promise<RunNodeRow[]> {
  if (runIds.length === 0) return [];
  return db.query<RunNodeRow>(
    `select ${NODE_COLUMNS} from run_node
      where run_id = any($1::uuid[])
      order by run_id, node_id, visit`,
    [runIds],
  );
}

/**
 * 耗时派生：按当前页 runIds 与 run_node.task_id 锚点批量读取 task 行。
 * 归属口径 = task.run_id ∈ runIds ∪ 锚点 task id（兼容历史 run_id 为空但仍是当前锚点的 task）。
 */
async function listRunTimingTasks(
  db: Db,
  runIds: string[],
  anchorTaskIds: string[],
): Promise<RunTimingTaskRow[]> {
  if (runIds.length === 0 && anchorTaskIds.length === 0) return [];
  return db.query<RunTimingTaskRow>(
    `select id, run_id, node_id, state, attempt, created_at, finished_at, answered_at
       from task
      where run_id = any($1::uuid[]) or id = any($2::uuid[])
      order by created_at asc, id asc`,
    [runIds, anchorTaskIds],
  );
}

/** 耗时派生：按 task id 批量读取全部 task_attempt 行。 */
async function listRunTimingAttempts(
  db: Db,
  taskIds: string[],
): Promise<RunTimingAttemptRow[]> {
  if (taskIds.length === 0) return [];
  return db.query<RunTimingAttemptRow>(
    `select task_id, attempt, dispatched_at, settled_at
       from task_attempt
      where task_id = any($1::uuid[])
      order by task_id, attempt`,
    [taskIds],
  );
}

/** 运行行的只读查询：详情、活跃运行、分页列表与重启恢复扫描。 */
export function createRunReads() {
  return {
    async findRun(db: Db, runId: string): Promise<RunRow | null> {
      return db.one<RunRow>(`select ${RUN_COLUMNS} from workflow_run where id = $1`, [runId]);
    },

    async findRunningByInstance(db: Db, instanceId: string): Promise<RunRow | null> {
      return db.one<RunRow>(
        `select ${RUN_COLUMNS} from workflow_run
          where instance_id = $1 and state = 'running'`,
        [instanceId],
      );
    },

    async listQueuedByInstance(db: Db, instanceId: string): Promise<RunRow[]> {
      return db.query<RunRow>(
        `select ${RUN_COLUMNS} from workflow_run
          where instance_id = $1 and state = 'queued'
          order by queued_at asc nulls last, id asc`,
        [instanceId],
      );
    },

    async listQueuedInstanceIds(db: Db): Promise<string[]> {
      const rows = await db.query<{ instance_id: string }>(
        `select distinct instance_id from workflow_run where state = 'queued'`,
      );
      return rows.map((row) => row.instance_id);
    },

    listRunInitiators,
    listRuns,
    listRunInterruptKinds,
    listRunTimingNodes,
    listRunTimingTasks,
    listRunTimingAttempts,
    async listActive(db: Db): Promise<RunRow[]> {
      return db.query<RunRow>(
        `select ${RUN_COLUMNS} from workflow_run
          where state in ('queued', 'running', 'waiting_confirm')
          order by created_at`,
      );
    },
  };
}
