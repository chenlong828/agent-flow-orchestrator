import type {
  Reference,
  ScheduledTaskReferenceOwner,
  ScheduledTaskReferenceReader,
} from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";

const COLUMNS: Record<ScheduledTaskReferenceOwner, string> = {
  workflow: "workflow_id",
  harness: "harness_id",
  trigger: "trigger_id",
};

type ReferenceRow = {
  id: string;
  name: string;
};

/** 计划任务引用读取；由组合根注入触发器删除、工作流删除与 Harness 删除的检查路径。 */
export function createScheduledTaskReferenceReader(deps: { db: Db }): ScheduledTaskReferenceReader {
  return {
    async active(owner, id): Promise<Reference[]> {
      const rows = await deps.db.query<ReferenceRow>(
        `select id, name from scheduled_task
          where ${COLUMNS[owner]} = $1
          order by lower(name) asc, id asc`,
        [id],
      );
      return rows.map((row) => ({ type: "scheduled_task" as const, id: row.id, name: row.name }));
    },
  };
}
