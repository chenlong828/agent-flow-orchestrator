-- 预定义任务、触发器任务绑定与触发执行记录（REQ-0013，2026-12-26 模型修订）。
-- 本特性尚未通过人工验收：直接重写 0006，不保留旧 scheduled_task/scheduled_execution。
-- 触发器 type/config 是后续多类型触发器的扩展点；本期只实现 timer。

create table "trigger_definition" (
  "id" uuid not null,
  "name" text not null,
  "type" text not null,
  "config" jsonb not null,
  "enabled" boolean default true not null,
  "next_fire_at" timestamp with time zone,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text
);

alter table "trigger_definition" add constraint "trigger_definition_pkey" PRIMARY KEY (id);
alter table "trigger_definition"
  add constraint "trigger_definition_name_check"
  CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "trigger_definition"
  add constraint "trigger_definition_type_check"
  CHECK (char_length(type) >= 1 AND char_length(type) <= 64);
alter table "trigger_definition"
  add constraint "trigger_definition_config_check"
  CHECK (jsonb_typeof(config) = 'object'::text);
alter table "trigger_definition"
  add constraint "trigger_definition_enabled_next_check"
  CHECK (enabled = (next_fire_at IS NOT NULL));
alter table "trigger_definition"
  add constraint "trigger_definition_revision_check"
  CHECK (revision >= 1);

CREATE UNIQUE INDEX trigger_definition_name_lower_key
  ON public.trigger_definition USING btree (lower(name));
CREATE INDEX trigger_definition_due_idx
  ON public.trigger_definition USING btree (next_fire_at)
  WHERE enabled AND next_fire_at IS NOT NULL;

create table "trigger_occurrence" (
  "id" uuid not null,
  "trigger_id" uuid not null,
  "scheduled_for" timestamp with time zone not null,
  "timezone" text not null,
  "created_at" timestamp with time zone default now() not null,
  "processed_at" timestamp with time zone
);

alter table "trigger_occurrence" add constraint "trigger_occurrence_pkey" PRIMARY KEY (id);
alter table "trigger_occurrence"
  add constraint "trigger_occurrence_trigger_id_fkey"
  FOREIGN KEY (trigger_id) REFERENCES trigger_definition(id) ON DELETE CASCADE;
alter table "trigger_occurrence"
  add constraint "trigger_occurrence_timezone_check"
  CHECK (char_length(timezone) >= 1 AND char_length(timezone) <= 64);

CREATE UNIQUE INDEX trigger_occurrence_trigger_scheduled_key
  ON public.trigger_occurrence USING btree (trigger_id, scheduled_for);
CREATE INDEX trigger_occurrence_pending_idx
  ON public.trigger_occurrence USING btree (created_at, id)
  WHERE processed_at IS NULL;

create table "predefined_task" (
  "id" uuid not null,
  "name" text not null,
  "workflow_id" uuid not null,
  "harness_id" uuid not null,
  "workspace_path" text not null,
  "intent_template" text not null,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text
);

alter table "predefined_task" add constraint "predefined_task_pkey" PRIMARY KEY (id);
alter table "predefined_task"
  add constraint "predefined_task_name_check"
  CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "predefined_task"
  add constraint "predefined_task_workspace_path_check"
  CHECK (
    char_length(workspace_path) >= 1
    AND char_length(workspace_path) <= 1024
    AND "left"(workspace_path, 1) = '/'::text
  );
alter table "predefined_task"
  add constraint "predefined_task_intent_template_check"
  CHECK (octet_length(intent_template) >= 1 AND octet_length(intent_template) <= 262144);
alter table "predefined_task"
  add constraint "predefined_task_revision_check"
  CHECK (revision >= 1);
alter table "predefined_task"
  add constraint "predefined_task_workflow_id_fkey"
  FOREIGN KEY (workflow_id) REFERENCES workflow(id) ON DELETE RESTRICT;
alter table "predefined_task"
  add constraint "predefined_task_harness_id_fkey"
  FOREIGN KEY (harness_id) REFERENCES harness(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX predefined_task_name_lower_key
  ON public.predefined_task USING btree (lower(name));
CREATE INDEX predefined_task_workflow_idx
  ON public.predefined_task USING btree (workflow_id);
CREATE INDEX predefined_task_harness_idx
  ON public.predefined_task USING btree (harness_id);

create table "trigger_task" (
  "id" uuid not null,
  "trigger_id" uuid not null,
  "predefined_task_id" uuid not null,
  "enabled" boolean default true not null,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text
);

alter table "trigger_task" add constraint "trigger_task_pkey" PRIMARY KEY (id);
alter table "trigger_task"
  add constraint "trigger_task_revision_check"
  CHECK (revision >= 1);
alter table "trigger_task"
  add constraint "trigger_task_trigger_id_fkey"
  FOREIGN KEY (trigger_id) REFERENCES trigger_definition(id) ON DELETE RESTRICT;
alter table "trigger_task"
  add constraint "trigger_task_predefined_task_id_fkey"
  FOREIGN KEY (predefined_task_id) REFERENCES predefined_task(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX trigger_task_trigger_task_key
  ON public.trigger_task USING btree (trigger_id, predefined_task_id);
CREATE INDEX trigger_task_trigger_idx
  ON public.trigger_task USING btree (trigger_id, enabled);
CREATE INDEX trigger_task_predefined_task_idx
  ON public.trigger_task USING btree (predefined_task_id);

create table "trigger_execution" (
  "id" uuid not null,
  "trigger_task_id" uuid not null,
  "trigger_id" uuid not null,
  "predefined_task_id" uuid not null,
  "trigger_occurrence_id" uuid not null,
  "scheduled_for" timestamp with time zone not null,
  "workflow_id" uuid not null,
  "harness_id" uuid not null,
  "workspace_path" text not null,
  "intent_markdown" text not null,
  "state" text not null,
  "attempts" integer default 0 not null,
  "run_id" uuid,
  "error" jsonb,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "started_at" timestamp with time zone
);

alter table "trigger_execution" add constraint "trigger_execution_pkey" PRIMARY KEY (id);
alter table "trigger_execution"
  add constraint "trigger_execution_trigger_task_id_fkey"
  FOREIGN KEY (trigger_task_id) REFERENCES trigger_task(id) ON DELETE CASCADE;
alter table "trigger_execution"
  add constraint "trigger_execution_state_check"
  CHECK (state = ANY (ARRAY['pending'::text, 'starting'::text, 'started'::text, 'failed'::text]));
alter table "trigger_execution"
  add constraint "trigger_execution_attempts_check"
  CHECK (attempts >= 0 AND attempts <= 2);
alter table "trigger_execution"
  add constraint "trigger_execution_started_check"
  CHECK (
    (state = 'started'::text AND run_id IS NOT NULL AND started_at IS NOT NULL)
    OR state <> 'started'::text
  );
alter table "trigger_execution"
  add constraint "trigger_execution_run_check"
  CHECK (run_id IS NULL OR state = 'started'::text);
alter table "trigger_execution"
  add constraint "trigger_execution_error_check"
  CHECK (error IS NULL OR jsonb_typeof(error) = 'object'::text);

CREATE UNIQUE INDEX trigger_execution_trigger_task_occurrence_key
  ON public.trigger_execution USING btree (trigger_task_id, trigger_occurrence_id);
CREATE INDEX trigger_execution_trigger_task_scheduled_idx
  ON public.trigger_execution USING btree (trigger_task_id, scheduled_for DESC, id);
CREATE INDEX trigger_execution_state_idx
  ON public.trigger_execution USING btree (state, created_at, id);
