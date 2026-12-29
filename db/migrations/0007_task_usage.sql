-- 任务结果 token 用量持久化（REQ-0104 / dashboard-stats-v1 §5）。
-- 只向前、只增表：按 (task_id, attempt) 唯一持久化已接受结果的 token 用量，
-- 重报幂等覆盖、同一任务多 attempt 各自成行；不回溯存量任务，无记录表示未采集。
create table "task_usage" (
  "task_id" uuid not null,
  "attempt" integer not null,
  "input_tokens" bigint default 0 not null,
  "output_tokens" bigint default 0 not null,
  "cache_read_tokens" bigint default 0 not null,
  "cache_write_tokens" bigint default 0 not null,
  "total_tokens" bigint default 0 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null
);

alter table "task_usage" add constraint "task_usage_pkey" PRIMARY KEY (task_id, attempt);
alter table "task_usage"
  add constraint "task_usage_attempt_check"
  CHECK (attempt >= 1 AND attempt <= 100);
alter table "task_usage"
  add constraint "task_usage_input_tokens_check"
  CHECK (input_tokens >= 0);
alter table "task_usage"
  add constraint "task_usage_output_tokens_check"
  CHECK (output_tokens >= 0);
alter table "task_usage"
  add constraint "task_usage_cache_read_tokens_check"
  CHECK (cache_read_tokens >= 0);
alter table "task_usage"
  add constraint "task_usage_cache_write_tokens_check"
  CHECK (cache_write_tokens >= 0);
alter table "task_usage"
  add constraint "task_usage_total_tokens_check"
  CHECK (total_tokens >= 0);
alter table "task_usage"
  add constraint "task_usage_task_id_attempt_fkey"
  FOREIGN KEY (task_id, attempt) REFERENCES task_attempt(task_id, attempt) ON DELETE CASCADE;
