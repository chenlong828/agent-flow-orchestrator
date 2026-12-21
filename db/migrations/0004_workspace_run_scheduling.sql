-- 同工作区多运行的排队与人工等待调度（REQ-0011）。
-- 只向前：增加队列事实、运行任务关联与调度优先级字段；不改执行面协议。

alter table "workflow_run"
  add column "queued_at" timestamp with time zone,
  add column "answered_at" timestamp with time zone,
  add column "continuation_at" timestamp with time zone;

alter table "workflow_run" drop constraint "workflow_run_state_check";
alter table "workflow_run"
  add constraint "workflow_run_state_check"
  CHECK (state = ANY (ARRAY[
    'created'::text, 'queued'::text, 'running'::text,
    'waiting_confirm'::text, 'waiting_resume'::text, 'done'::text
  ]));

-- 同一工作区同一时刻最多一个已获得执行位的 run。
create unique index "workflow_run_running_instance_key"
  on "workflow_run" ("instance_id")
  where "state" = 'running'::text;

create index "workflow_run_instance_queue_idx"
  on "workflow_run" ("instance_id", "state", "queued_at");

-- 待人工答复的确认点：节点仍归 run 编排，答复在等待工作区执行位期间冻结。
alter table "run_node" add column "pending_answer" jsonb;

-- 调度器任务：run 归属、调度优先级与按 run 的提示词历史。
alter table "task"
  add column "run_id" uuid,
  add column "answered_at" timestamp with time zone,
  add column "continuation_at" timestamp with time zone;

create index "task_run_node_idx" on "task" ("run_id", "node_id", "created_at");

-- 历史任务回填 run 归属：先认当前节点锚点，再用 run 的 task-space 唯一路径匹配。
update "task" t
   set "run_id" = n."run_id"
  from "run_node" n
 where t."run_id" is null
   and n."task_id" = t."id";

update "task" t
   set "run_id" = r."id"
  from "workflow_run" r
 where t."run_id" is null
   and t."instance_id" = r."instance_id"
   and t."task_space_path" = r."task_space_path";
