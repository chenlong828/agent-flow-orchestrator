import type { Db } from "../../core/platform/index.ts";
import type { RunRow } from "./types.ts";
import { RUN_COLUMNS, type RunListQuery, type RunRowList } from "./store-types.ts";

/** 分页运行列表：工作区/状态/可见性过滤；queue 排序按真实执行顺序。 */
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

    listRuns,
    async listActive(db: Db): Promise<RunRow[]> {
      return db.query<RunRow>(
        `select ${RUN_COLUMNS} from workflow_run
          where state in ('queued', 'running', 'waiting_confirm')
          order by created_at`,
      );
    },
  };
}
