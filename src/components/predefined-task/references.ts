import type {
  PredefinedTaskReferenceOwner,
  PredefinedTaskReferenceReader,
  Reference,
} from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";

type ReferenceRow = {
  id: string;
  name: string;
};

/** 预定义任务引用读取；供触发器、工作流与 Harness 删除保护合并来源。 */
export function createPredefinedTaskReferenceReader(deps: { db: Db }): PredefinedTaskReferenceReader {
  return {
    async active(owner: PredefinedTaskReferenceOwner, id): Promise<Reference[]> {
      const rows = await referenceRows(deps.db, owner, id);
      return rows.map((row) => ({
        type: "predefined_task" as const,
        id: row.id,
        name: row.name,
      }));
    },
  };
}

function referenceRows(
  db: Db,
  owner: PredefinedTaskReferenceOwner,
  id: string,
): Promise<ReferenceRow[]> {
  if (owner === "trigger") {
    return db.query<ReferenceRow>(
      `select t.id, t.name
         from trigger_task tt
         join predefined_task t on t.id = tt.predefined_task_id
        where tt.trigger_id = $1
        order by lower(t.name) asc, t.id asc`,
      [id],
    );
  }
  const column = owner === "workflow" ? "workflow_id" : "harness_id";
  return db.query<ReferenceRow>(
    `select id, name from predefined_task
      where ${column} = $1
      order by lower(name) asc, id asc`,
    [id],
  );
}
