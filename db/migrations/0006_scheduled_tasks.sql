-- 计划任务：定时触发器、触发事实、计划任务与触发执行记录（REQ-0013）。
-- 只向前：新增表；不改旧表与执行面协议。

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
  CHECK (type = 'timer'::text);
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

create table "scheduled_task" (
  "id" uuid not null,
  "name" text not null,
  "trigger_id" uuid not null,
  "workflow_id" uuid not null,
  "harness_id" uuid not null,
  "workspace_path" text not null,
  "intent_template" text not null,
  "enabled" boolean default true not null,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text
);

alter table "scheduled_task" add constraint "scheduled_task_pkey" PRIMARY KEY (id);
alter table "scheduled_task"
  add constraint "scheduled_task_name_check"
  CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "scheduled_task"
  add constraint "scheduled_task_workspace_path_check"
  CHECK (
    char_length(workspace_path) >= 1
    AND char_length(workspace_path) <= 1024
    AND "left"(workspace_path, 1) = '/'::text
  );
alter table "scheduled_task"
  add constraint "scheduled_task_intent_template_check"
  CHECK (octet_length(intent_template) >= 1 AND octet_length(intent_template) <= 262144);
alter table "scheduled_task"
  add constraint "scheduled_task_revision_check"
  CHECK (revision >= 1);
alter table "scheduled_task"
  add constraint "scheduled_task_trigger_id_fkey"
  FOREIGN KEY (trigger_id) REFERENCES trigger_definition(id) ON DELETE RESTRICT;
alter table "scheduled_task"
  add constraint "scheduled_task_workflow_id_fkey"
  FOREIGN KEY (workflow_id) REFERENCES workflow(id) ON DELETE RESTRICT;
alter table "scheduled_task"
  add constraint "scheduled_task_harness_id_fkey"
  FOREIGN KEY (harness_id) REFERENCES harness(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX scheduled_task_name_lower_key
  ON public.scheduled_task USING btree (lower(name));
CREATE INDEX scheduled_task_trigger_idx
  ON public.scheduled_task USING btree (trigger_id, enabled);
CREATE INDEX scheduled_task_workflow_idx
  ON public.scheduled_task USING btree (workflow_id);
CREATE INDEX scheduled_task_harness_idx
  ON public.scheduled_task USING btree (harness_id);

create table "scheduled_execution" (
  "id" uuid not null,
  "task_id" uuid not null,
  "trigger_id" uuid not null,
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

alter table "scheduled_execution" add constraint "scheduled_execution_pkey" PRIMARY KEY (id);
alter table "scheduled_execution"
  add constraint "scheduled_execution_task_id_fkey"
  FOREIGN KEY (task_id) REFERENCES scheduled_task(id) ON DELETE CASCADE;
alter table "scheduled_execution"
  add constraint "scheduled_execution_state_check"
  CHECK (state = ANY (ARRAY['pending'::text, 'starting'::text, 'started'::text, 'failed'::text]));
alter table "scheduled_execution"
  add constraint "scheduled_execution_attempts_check"
  CHECK (attempts >= 0 AND attempts <= 2);
alter table "scheduled_execution"
  add constraint "scheduled_execution_started_check"
  CHECK (
    (state = 'started'::text AND run_id IS NOT NULL AND started_at IS NOT NULL)
    OR state <> 'started'::text
  );
alter table "scheduled_execution"
  add constraint "scheduled_execution_run_check"
  CHECK (run_id IS NULL OR state = 'started'::text);
alter table "scheduled_execution"
  add constraint "scheduled_execution_error_check"
  CHECK (error IS NULL OR jsonb_typeof(error) = 'object'::text);

CREATE UNIQUE INDEX scheduled_execution_task_occurrence_key
  ON public.scheduled_execution USING btree (task_id, trigger_occurrence_id);
CREATE INDEX scheduled_execution_task_scheduled_idx
  ON public.scheduled_execution USING btree (task_id, scheduled_for DESC, id);
CREATE INDEX scheduled_execution_state_idx
  ON public.scheduled_execution USING btree (state, created_at, id);
