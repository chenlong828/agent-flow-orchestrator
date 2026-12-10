-- 运行列表可见性：已结束/demo 运行可标记隐藏，默认列表不返回 hidden 行。
-- 只加列与索引，不回填；存量记录保持 false。
alter table "workflow_run" add column "hidden" boolean default false not null;

create index "workflow_run_hidden_created_at_idx"
  on "workflow_run" ("hidden", "created_at" desc, "id" desc);
