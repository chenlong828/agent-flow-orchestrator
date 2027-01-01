-- 外部中断可续跑与人工暂停（REQ-0115）：所有列可空或有默认值，兼容既有数据。

alter table "run_node"
  add column "interrupt_kind" text,
  add column "resume_count" integer default 0 not null,
  add column "resume_prompt" text;

alter table "run_node" add constraint "run_node_interrupt_kind_check"
  check (interrupt_kind is null or interrupt_kind = any (array['timeout'::text,'external'::text,'manual_pause'::text]));
alter table "run_node" add constraint "run_node_resume_count_check"
  check (resume_count >= 0);
alter table "run_node" add constraint "run_node_resume_prompt_check"
  check (resume_prompt is null or (char_length(resume_prompt) >= 1 and octet_length(resume_prompt) <= 16384));

-- 既有等待继续节点都是超时路径：回填中断类型，历史终态行不动。
update "run_node" set "interrupt_kind" = 'timeout'
 where "state" = 'waiting_resume' and "interrupt_kind" is null;

alter table "task"
  add column "resume_prompt" text,
  add column "pause_requested_at" timestamp with time zone;

alter table "task" add constraint "task_resume_prompt_check"
  check (resume_prompt is null or (char_length(resume_prompt) >= 1 and octet_length(resume_prompt) <= 16384));

alter table "task_attempt" add column "resume_prompt" text;
alter table "task_attempt" add constraint "task_attempt_resume_prompt_check"
  check (resume_prompt is null or (char_length(resume_prompt) >= 1 and octet_length(resume_prompt) <= 16384));
