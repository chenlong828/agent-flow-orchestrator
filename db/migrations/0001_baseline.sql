-- 单基线：折叠 0001–0016 后的当前业务表结构。
-- 由 docs/works/2026-12-03-db-baseline-squash/generate-baseline.ts 从最终 schema 生成；
-- 后续结构变更只在文件末尾追加新迁移，不再改本文件。

create table "expert" (
  "id" uuid not null,
  "name" text not null,
  "color" text not null,
  "role" text not null,
  "enabled" boolean default true not null,
  "duty" text default ''::text not null,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text
);

create table "expert_persona" (
  "expert_id" uuid not null,
  "position" integer not null,
  "value" text not null
);

create table "expert_skill" (
  "expert_id" uuid not null,
  "skill_id" uuid not null,
  "position" integer not null
);

create table "harness" (
  "id" uuid not null,
  "name" text not null,
  "kind" text not null,
  "address" text not null,
  "access_mode" text not null,
  "description" text default ''::text not null,
  "concurrency_max" integer not null,
  "queue_policy" text not null,
  "enabled" boolean default true not null,
  "client_id" text,
  "client_token" text,
  "health" text default 'unknown'::text not null,
  "last_heartbeat_at" timestamp with time zone,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text
);

create table "harness_tag" (
  "harness_id" uuid not null,
  "position" integer not null,
  "tag" text not null
);

create table "instance" (
  "id" uuid not null,
  "client_id" text not null,
  "workspace_path" text not null,
  "state" text default 'active'::text not null,
  "enrolled_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null
);

create table "run_artifact" (
  "id" uuid not null,
  "run_id" uuid not null,
  "node_id" text,
  "visit" integer,
  "attempt" integer,
  "kind" text not null,
  "store_key" text not null,
  "size_bytes" bigint not null,
  "sha256" text not null,
  "created_at" timestamp with time zone default now() not null
);

create table "run_input" (
  "id" uuid not null,
  "run_id" uuid,
  "position" integer,
  "name" text not null,
  "media_type" text not null,
  "size_bytes" bigint not null,
  "sha256" text not null,
  "store_key" text not null,
  "state" text not null,
  "created_at" timestamp with time zone default now() not null,
  "bound_at" timestamp with time zone
);

create table "run_node" (
  "run_id" uuid not null,
  "node_id" text not null,
  "visit" integer default 1 not null,
  "node_type" text not null,
  "expert_id" uuid,
  "state" text default 'queued'::text not null,
  "task_id" uuid,
  "verdict" jsonb,
  "message" text,
  "error" jsonb,
  "dispatched_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "enter_reason" jsonb,
  "session_id" text,
  "expert_name" text
);

create table "skill" (
  "id" uuid not null,
  "name" text not null,
  "category_code" text not null,
  "description" text not null,
  "package_key" text not null,
  "package_digest" text default ''::text not null,
  "package_size" integer default 0 not null,
  "version" text not null,
  "enabled" boolean default true not null,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text,
  "slug" text not null
);

create table "skill_category" (
  "code" text not null,
  "label" text not null,
  "position" integer not null
);

create table "skill_draft" (
  "id" uuid not null,
  "skill_id" uuid,
  "base_revision" integer,
  "base_version" text,
  "expires_at" timestamp with time zone not null,
  "created_at" timestamp with time zone default now() not null,
  "created_by" text not null,
  "updated_by" text not null
);

create table "skill_tag" (
  "skill_id" uuid not null,
  "position" integer not null,
  "tag" text not null
);

create table "task" (
  "id" uuid not null,
  "instance_id" uuid not null,
  "node_id" text not null,
  "attempt" integer default 1 not null,
  "state" text default 'queued'::text not null,
  "prompt" text not null,
  "workspace_path" text not null,
  "timeout_ms" integer not null,
  "skill_set" jsonb not null,
  "skill_set_digest" text not null,
  "outcome" text,
  "error" jsonb,
  "not_before" timestamp with time zone default now() not null,
  "dispatched_at" timestamp with time zone,
  "cancel_requested_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "task_space_path" text default ''::text not null,
  "result_signal" jsonb,
  "resume_session_id" text
);

create table "task_attempt" (
  "task_id" uuid not null,
  "attempt" integer not null,
  "client_id" text not null,
  "dispatched_at" timestamp with time zone not null,
  "settled_at" timestamp with time zone,
  "outcome" text
);

create table "tool" (
  "id" uuid not null,
  "name" text not null,
  "kind" text not null,
  "invocation" text not null,
  "description" text default ''::text not null,
  "harness_id" uuid not null,
  "timeout_ms" integer not null,
  "status" text default 'unverified'::text not null,
  "last_debug_at" timestamp with time zone,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text
);

create table "tool_param" (
  "tool_id" uuid not null,
  "position" integer not null,
  "param_key" text not null,
  "param_type" text not null,
  "description" text default ''::text not null
);

create table "workflow" (
  "id" uuid not null,
  "name" text not null,
  "type" text not null,
  "description" text default ''::text not null,
  "revision" integer default 1 not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "updated_by" text
);

create table "workflow_definition" (
  "workflow_id" uuid not null,
  "graph" jsonb not null,
  "updated_at" timestamp with time zone default now() not null,
  "updated_by" text
);

create table "workflow_expert_ref" (
  "workflow_id" uuid not null,
  "node_id" text not null,
  "expert_id" uuid not null
);

create table "workflow_run" (
  "id" uuid not null,
  "workflow_id" uuid,
  "workflow_revision" integer not null,
  "graph_snapshot" jsonb not null,
  "intent_markdown" text not null,
  "harness_id" uuid,
  "client_id" text not null,
  "instance_id" uuid not null,
  "workspace_path" text not null,
  "task_space_path" text not null,
  "auto_confirm" boolean default false not null,
  "state" text default 'created'::text not null,
  "outcome" text,
  "current_node_id" text,
  "archive_state" text default 'none'::text not null,
  "finished_at" timestamp with time zone,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "created_by" text,
  "result" jsonb,
  "workflow_ref_id" uuid not null,
  "harness_ref_id" uuid not null,
  "workflow_name" text not null,
  "harness_name" text not null
);

alter table "expert" add constraint "expert_pkey" PRIMARY KEY (id);
alter table "expert_persona" add constraint "expert_persona_pkey" PRIMARY KEY (expert_id, "position");
alter table "expert_skill" add constraint "expert_skill_pkey" PRIMARY KEY (expert_id, "position");
alter table "harness" add constraint "harness_pkey" PRIMARY KEY (id);
alter table "harness_tag" add constraint "harness_tag_pkey" PRIMARY KEY (harness_id, "position");
alter table "instance" add constraint "instance_pkey" PRIMARY KEY (id);
alter table "run_artifact" add constraint "run_artifact_pkey" PRIMARY KEY (id);
alter table "run_input" add constraint "run_input_pkey" PRIMARY KEY (id);
alter table "run_node" add constraint "run_node_pkey" PRIMARY KEY (run_id, node_id, visit);
alter table "skill" add constraint "skill_pkey" PRIMARY KEY (id);
alter table "skill_category" add constraint "skill_category_pkey" PRIMARY KEY (code);
alter table "skill_draft" add constraint "skill_draft_pkey" PRIMARY KEY (id);
alter table "skill_tag" add constraint "skill_tag_pkey" PRIMARY KEY (skill_id, "position");
alter table "task" add constraint "task_pkey" PRIMARY KEY (id);
alter table "task_attempt" add constraint "task_attempt_pkey" PRIMARY KEY (task_id, attempt);
alter table "tool" add constraint "tool_pkey" PRIMARY KEY (id);
alter table "tool_param" add constraint "tool_param_pkey" PRIMARY KEY (tool_id, "position");
alter table "workflow" add constraint "workflow_pkey" PRIMARY KEY (id);
alter table "workflow_definition" add constraint "workflow_definition_pkey" PRIMARY KEY (workflow_id);
alter table "workflow_expert_ref" add constraint "workflow_expert_ref_pkey" PRIMARY KEY (workflow_id, node_id);
alter table "workflow_run" add constraint "workflow_run_pkey" PRIMARY KEY (id);
alter table "expert_skill" add constraint "expert_skill_expert_id_skill_id_key" UNIQUE (expert_id, skill_id);
alter table "harness_tag" add constraint "harness_tag_harness_id_tag_key" UNIQUE (harness_id, tag);
alter table "instance" add constraint "instance_client_id_workspace_path_key" UNIQUE (client_id, workspace_path);
alter table "run_input" add constraint "run_input_store_key_key" UNIQUE (store_key);
alter table "skill" add constraint "skill_package_key_key" UNIQUE (package_key);
alter table "skill_category" add constraint "skill_category_position_key" UNIQUE ("position");
alter table "skill_tag" add constraint "skill_tag_skill_id_tag_key" UNIQUE (skill_id, tag);
alter table "tool_param" add constraint "tool_param_tool_id_param_key_key" UNIQUE (tool_id, param_key);
alter table "expert" add constraint "expert_color_check" CHECK (color ~ '^#[0-9A-Fa-f]{6}$'::text);
alter table "expert" add constraint "expert_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "expert" add constraint "expert_revision_check" CHECK (revision >= 1);
alter table "expert" add constraint "expert_role_check" CHECK (char_length(role) >= 1 AND char_length(role) <= 200);
alter table "expert_persona" add constraint "expert_persona_position_check" CHECK ("position" >= 0);
alter table "expert_persona" add constraint "expert_persona_value_check" CHECK (char_length(value) > 0);
alter table "expert_skill" add constraint "expert_skill_position_check" CHECK ("position" >= 0);
alter table "harness" add constraint "harness_access_mode_check" CHECK (access_mode = ANY (ARRAY['agent'::text, 'ssh'::text, 'container_registry'::text]));
alter table "harness" add constraint "harness_address_check" CHECK (char_length(address) >= 1 AND char_length(address) <= 200);
alter table "harness" add constraint "harness_check" CHECK (client_token IS NULL OR client_id IS NOT NULL);
alter table "harness" add constraint "harness_client_id_check" CHECK (client_id IS NULL OR char_length(client_id) >= 1 AND char_length(client_id) <= 64 AND client_id !~ '\s'::text);
alter table "harness" add constraint "harness_client_token_check" CHECK (client_token IS NULL OR char_length(client_token) >= 1 AND char_length(client_token) <= 128 AND client_token !~ '\s'::text);
alter table "harness" add constraint "harness_concurrency_max_check" CHECK (concurrency_max >= 1);
alter table "harness" add constraint "harness_description_check" CHECK (char_length(description) <= 500);
alter table "harness" add constraint "harness_health_check" CHECK (health = ANY (ARRAY['unknown'::text, 'online'::text, 'offline'::text, 'overloaded'::text]));
alter table "harness" add constraint "harness_kind_check" CHECK (kind = ANY (ARRAY['container'::text, 'server'::text, 'desktop'::text, 'laptop'::text]));
alter table "harness" add constraint "harness_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "harness" add constraint "harness_queue_policy_check" CHECK (queue_policy = ANY (ARRAY['fifo'::text, 'priority'::text]));
alter table "harness" add constraint "harness_revision_check" CHECK (revision >= 1);
alter table "harness_tag" add constraint "harness_tag_position_check" CHECK ("position" >= 0);
alter table "harness_tag" add constraint "harness_tag_tag_check" CHECK (char_length(tag) > 0);
alter table "instance" add constraint "instance_client_id_check" CHECK (char_length(client_id) >= 1 AND char_length(client_id) <= 64 AND client_id !~ '\s'::text);
alter table "instance" add constraint "instance_state_check" CHECK (state = ANY (ARRAY['active'::text, 'retired'::text]));
alter table "instance" add constraint "instance_workspace_path_check" CHECK (char_length(workspace_path) >= 1 AND char_length(workspace_path) <= 1024 AND "left"(workspace_path, 1) = '/'::text);
alter table "run_artifact" add constraint "run_artifact_attempt_check" CHECK (attempt IS NULL OR attempt >= 1 AND attempt <= 100);
alter table "run_artifact" add constraint "run_artifact_check" CHECK (kind = 'archive'::text AND node_id IS NULL AND visit IS NULL AND attempt IS NULL OR kind = 'session_log'::text AND node_id IS NOT NULL AND visit IS NOT NULL AND attempt IS NOT NULL);
alter table "run_artifact" add constraint "run_artifact_kind_check" CHECK (kind = ANY (ARRAY['session_log'::text, 'archive'::text]));
alter table "run_artifact" add constraint "run_artifact_sha256_check" CHECK (sha256 ~ '^[0-9a-f]{64}$'::text);
alter table "run_artifact" add constraint "run_artifact_size_bytes_check" CHECK (size_bytes >= 0);
alter table "run_artifact" add constraint "run_artifact_store_key_check" CHECK (char_length(store_key) >= 1 AND char_length(store_key) <= 1024);
alter table "run_artifact" add constraint "run_artifact_visit_check" CHECK (visit IS NULL OR visit >= 1 AND visit <= 100);
alter table "run_input" add constraint "run_input_check" CHECK (state = 'staged'::text AND run_id IS NULL AND "position" IS NULL AND bound_at IS NULL OR state = 'bound'::text AND run_id IS NOT NULL AND "position" IS NOT NULL AND bound_at IS NOT NULL);
alter table "run_input" add constraint "run_input_media_type_check" CHECK (media_type = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text, 'image/gif'::text]));
alter table "run_input" add constraint "run_input_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 200);
alter table "run_input" add constraint "run_input_position_check" CHECK ("position" IS NULL OR "position" >= 1 AND "position" <= 100);
alter table "run_input" add constraint "run_input_sha256_check" CHECK (sha256 ~ '^[0-9a-f]{64}$'::text);
alter table "run_input" add constraint "run_input_size_bytes_check" CHECK (size_bytes > 0);
alter table "run_input" add constraint "run_input_state_check" CHECK (state = ANY (ARRAY['staged'::text, 'bound'::text]));
alter table "run_node" add constraint "run_node_check" CHECK (state <> 'dispatched'::text OR task_id IS NOT NULL);
alter table "run_node" add constraint "run_node_enter_reason_check" CHECK (enter_reason IS NULL OR jsonb_typeof(enter_reason) = 'object'::text);
alter table "run_node" add constraint "run_node_node_id_check" CHECK (char_length(node_id) >= 1 AND char_length(node_id) <= 64 AND node_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'::text);
alter table "run_node" add constraint "run_node_node_type_check" CHECK (node_type = ANY (ARRAY['start'::text, 'agent'::text, 'split'::text, 'review'::text, 'confirm'::text, 'fanout'::text, 'end'::text]));
alter table "run_node" add constraint "run_node_state_check" CHECK (state = ANY (ARRAY['queued'::text, 'dispatched'::text, 'waiting_confirm'::text, 'waiting_resume'::text, 'succeeded'::text, 'rejected'::text, 'failed'::text]));
alter table "run_node" add constraint "run_node_visit_check" CHECK (visit >= 1 AND visit <= 100);
alter table "skill" add constraint "skill_description_check" CHECK (char_length(description) >= 1 AND char_length(description) <= 400);
alter table "skill" add constraint "skill_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "skill" add constraint "skill_package_digest_check" CHECK (package_digest ~ '^([0-9a-f]{64})?$'::text);
alter table "skill" add constraint "skill_package_size_check" CHECK (package_size >= 0);
alter table "skill" add constraint "skill_revision_check" CHECK (revision >= 1);
alter table "skill" add constraint "skill_slug_format" CHECK (char_length(slug) >= 1 AND char_length(slug) <= 64 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text);
alter table "skill" add constraint "skill_version_check" CHECK (version ~ '^v[0-9]+\.[0-9]+$'::text);
alter table "skill_category" add constraint "skill_category_position_check" CHECK ("position" >= 0);
alter table "skill_draft" add constraint "skill_draft_base_revision_check" CHECK (base_revision IS NULL OR base_revision >= 1);
alter table "skill_draft" add constraint "skill_draft_base_version_check" CHECK (base_version IS NULL OR base_version ~ '^v[0-9]+\.[0-9]+$'::text);
alter table "skill_draft" add constraint "skill_draft_check" CHECK (skill_id IS NULL AND base_revision IS NULL AND base_version IS NULL OR skill_id IS NOT NULL AND base_revision IS NOT NULL AND base_version IS NOT NULL);
alter table "skill_tag" add constraint "skill_tag_position_check" CHECK ("position" >= 0);
alter table "skill_tag" add constraint "skill_tag_tag_check" CHECK (char_length(tag) > 0);
alter table "task" add constraint "task_attempt_check" CHECK (attempt >= 1 AND attempt <= 100);
alter table "task" add constraint "task_check" CHECK (state <> 'done'::text OR outcome IS NOT NULL);
alter table "task" add constraint "task_check1" CHECK (state <> 'dispatched'::text OR dispatched_at IS NOT NULL);
alter table "task" add constraint "task_node_id_check" CHECK (char_length(node_id) >= 1 AND char_length(node_id) <= 200);
alter table "task" add constraint "task_outcome_check" CHECK (outcome IS NULL OR (outcome = ANY (ARRAY['succeeded'::text, 'failed'::text, 'cancelled'::text, 'timeout'::text])));
alter table "task" add constraint "task_prompt_check" CHECK (char_length(prompt) >= 1 AND char_length(prompt) <= 1048576);
alter table "task" add constraint "task_result_signal_check" CHECK (result_signal IS NULL OR jsonb_typeof(result_signal) = 'object'::text);
alter table "task" add constraint "task_resume_session_id_check" CHECK (resume_session_id IS NULL OR char_length(resume_session_id) >= 1 AND char_length(resume_session_id) <= 200);
alter table "task" add constraint "task_skill_set_digest_check" CHECK (char_length(skill_set_digest) > 0);
alter table "task" add constraint "task_state_check" CHECK (state = ANY (ARRAY['queued'::text, 'dispatched'::text, 'done'::text]));
alter table "task" add constraint "task_task_space_path_check" CHECK (task_space_path = ''::text OR "left"(task_space_path, 1) = '/'::text);
alter table "task" add constraint "task_timeout_ms_check" CHECK (timeout_ms > 0);
alter table "task_attempt" add constraint "task_attempt_attempt_check" CHECK (attempt >= 1 AND attempt <= 100);
alter table "task_attempt" add constraint "task_attempt_outcome_check" CHECK (outcome IS NULL OR (outcome = ANY (ARRAY['succeeded'::text, 'failed'::text, 'cancelled'::text, 'timeout'::text])));
alter table "tool" add constraint "tool_description_check" CHECK (char_length(description) <= 500);
alter table "tool" add constraint "tool_invocation_check" CHECK (char_length(invocation) >= 1 AND char_length(invocation) <= 500);
alter table "tool" add constraint "tool_kind_check" CHECK (kind = ANY (ARRAY['mcp'::text, 'cli'::text, 'script'::text]));
alter table "tool" add constraint "tool_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "tool" add constraint "tool_revision_check" CHECK (revision >= 1);
alter table "tool" add constraint "tool_status_check" CHECK (status = ANY (ARRAY['unverified'::text, 'available'::text, 'unavailable'::text]));
alter table "tool" add constraint "tool_timeout_ms_check" CHECK (timeout_ms >= 1000 AND timeout_ms <= 600000);
alter table "tool_param" add constraint "tool_param_param_key_check" CHECK (char_length(param_key) > 0);
alter table "tool_param" add constraint "tool_param_param_type_check" CHECK (param_type = ANY (ARRAY['string'::text, 'int'::text]));
alter table "tool_param" add constraint "tool_param_position_check" CHECK ("position" >= 0);
alter table "workflow" add constraint "workflow_description_check" CHECK (char_length(description) <= 500);
alter table "workflow" add constraint "workflow_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "workflow" add constraint "workflow_revision_check" CHECK (revision >= 1);
alter table "workflow" add constraint "workflow_type_check" CHECK (char_length(type) >= 1 AND char_length(type) <= 40);
alter table "workflow_definition" add constraint "workflow_definition_graph_check" CHECK (jsonb_typeof(graph) = 'object'::text AND jsonb_typeof(graph -> 'stages'::text) = 'array'::text AND jsonb_typeof(graph -> 'nodes'::text) = 'array'::text AND jsonb_typeof(graph -> 'edges'::text) = 'array'::text);
alter table "workflow_expert_ref" add constraint "workflow_expert_ref_node_id_check" CHECK (node_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'::text);
alter table "workflow_run" add constraint "workflow_run_archive_state_check" CHECK (archive_state = ANY (ARRAY['none'::text, 'pending'::text, 'stored'::text, 'failed'::text]));
alter table "workflow_run" add constraint "workflow_run_check" CHECK (state <> 'done'::text OR outcome IS NOT NULL);
alter table "workflow_run" add constraint "workflow_run_check1" CHECK (state <> 'done'::text OR finished_at IS NOT NULL);
alter table "workflow_run" add constraint "workflow_run_client_id_check" CHECK (char_length(client_id) >= 1 AND char_length(client_id) <= 64 AND client_id !~ '\s'::text);
alter table "workflow_run" add constraint "workflow_run_graph_snapshot_check" CHECK (jsonb_typeof(graph_snapshot) = 'object'::text);
alter table "workflow_run" add constraint "workflow_run_history_detached" CHECK (state <> 'done'::text OR workflow_id IS NULL AND harness_id IS NULL);
alter table "workflow_run" add constraint "workflow_run_intent_markdown_check" CHECK (char_length(intent_markdown) >= 1 AND char_length(intent_markdown) <= 262144);
alter table "workflow_run" add constraint "workflow_run_outcome_check" CHECK (outcome IS NULL OR (outcome = ANY (ARRAY['succeeded'::text, 'failed'::text, 'cancelled'::text])));
alter table "workflow_run" add constraint "workflow_run_state_check" CHECK (state = ANY (ARRAY['created'::text, 'running'::text, 'waiting_confirm'::text, 'waiting_resume'::text, 'done'::text]));
alter table "workflow_run" add constraint "workflow_run_task_space_path_check" CHECK (char_length(task_space_path) >= 1 AND char_length(task_space_path) <= 1024 AND "left"(task_space_path, 1) = '/'::text);
alter table "workflow_run" add constraint "workflow_run_workflow_revision_check" CHECK (workflow_revision >= 1);
alter table "workflow_run" add constraint "workflow_run_workspace_path_check" CHECK (char_length(workspace_path) >= 1 AND char_length(workspace_path) <= 1024 AND "left"(workspace_path, 1) = '/'::text);
alter table "expert_persona" add constraint "expert_persona_expert_id_fkey" FOREIGN KEY (expert_id) REFERENCES expert(id) ON DELETE CASCADE;
alter table "expert_skill" add constraint "expert_skill_expert_id_fkey" FOREIGN KEY (expert_id) REFERENCES expert(id) ON DELETE CASCADE;
alter table "expert_skill" add constraint "expert_skill_skill_id_fkey" FOREIGN KEY (skill_id) REFERENCES skill(id) ON DELETE RESTRICT;
alter table "harness_tag" add constraint "harness_tag_harness_id_fkey" FOREIGN KEY (harness_id) REFERENCES harness(id) ON DELETE CASCADE;
alter table "run_artifact" add constraint "run_artifact_run_id_fkey" FOREIGN KEY (run_id) REFERENCES workflow_run(id) ON DELETE CASCADE;
alter table "run_input" add constraint "run_input_run_id_fkey" FOREIGN KEY (run_id) REFERENCES workflow_run(id) ON DELETE CASCADE;
alter table "run_node" add constraint "run_node_expert_id_fkey" FOREIGN KEY (expert_id) REFERENCES expert(id) ON DELETE RESTRICT;
alter table "run_node" add constraint "run_node_run_id_fkey" FOREIGN KEY (run_id) REFERENCES workflow_run(id) ON DELETE CASCADE;
alter table "skill" add constraint "skill_category_code_fkey" FOREIGN KEY (category_code) REFERENCES skill_category(code) ON DELETE RESTRICT;
alter table "skill_draft" add constraint "skill_draft_skill_id_fkey" FOREIGN KEY (skill_id) REFERENCES skill(id) ON DELETE CASCADE;
alter table "skill_tag" add constraint "skill_tag_skill_id_fkey" FOREIGN KEY (skill_id) REFERENCES skill(id) ON DELETE CASCADE;
alter table "task" add constraint "task_instance_id_fkey" FOREIGN KEY (instance_id) REFERENCES instance(id) ON DELETE RESTRICT;
alter table "task_attempt" add constraint "task_attempt_task_id_fkey" FOREIGN KEY (task_id) REFERENCES task(id) ON DELETE CASCADE;
alter table "tool" add constraint "tool_harness_id_fkey" FOREIGN KEY (harness_id) REFERENCES harness(id) ON DELETE RESTRICT;
alter table "tool_param" add constraint "tool_param_tool_id_fkey" FOREIGN KEY (tool_id) REFERENCES tool(id) ON DELETE CASCADE;
alter table "workflow_definition" add constraint "workflow_definition_workflow_id_fkey" FOREIGN KEY (workflow_id) REFERENCES workflow(id) ON DELETE CASCADE;
alter table "workflow_expert_ref" add constraint "workflow_expert_ref_expert_id_fkey" FOREIGN KEY (expert_id) REFERENCES expert(id) ON DELETE RESTRICT;
alter table "workflow_expert_ref" add constraint "workflow_expert_ref_workflow_id_fkey" FOREIGN KEY (workflow_id) REFERENCES workflow(id) ON DELETE CASCADE;
alter table "workflow_run" add constraint "workflow_run_harness_id_fkey" FOREIGN KEY (harness_id) REFERENCES harness(id) ON DELETE RESTRICT;
alter table "workflow_run" add constraint "workflow_run_instance_id_fkey" FOREIGN KEY (instance_id) REFERENCES instance(id) ON DELETE RESTRICT;
alter table "workflow_run" add constraint "workflow_run_workflow_id_fkey" FOREIGN KEY (workflow_id) REFERENCES workflow(id) ON DELETE RESTRICT;

CREATE INDEX expert_enabled_idx ON public.expert USING btree (enabled);
CREATE UNIQUE INDEX expert_name_lower_key ON public.expert USING btree (lower(name));
CREATE INDEX expert_updated_at_idx ON public.expert USING btree (updated_at DESC);

CREATE INDEX expert_skill_skill_id_idx ON public.expert_skill USING btree (skill_id);

CREATE UNIQUE INDEX harness_client_id_key ON public.harness USING btree (client_id);
CREATE UNIQUE INDEX harness_client_token_key ON public.harness USING btree (client_token);
CREATE INDEX harness_enabled_idx ON public.harness USING btree (enabled);
CREATE INDEX harness_health_idx ON public.harness USING btree (health);
CREATE INDEX harness_kind_idx ON public.harness USING btree (kind);
CREATE UNIQUE INDEX harness_name_lower_key ON public.harness USING btree (lower(name));
CREATE INDEX harness_updated_at_idx ON public.harness USING btree (updated_at DESC);

CREATE INDEX instance_client_id_idx ON public.instance USING btree (client_id);
CREATE INDEX instance_state_idx ON public.instance USING btree (state);

CREATE UNIQUE INDEX run_artifact_archive_key ON public.run_artifact USING btree (run_id) WHERE (kind = 'archive'::text);
CREATE UNIQUE INDEX run_artifact_log_key ON public.run_artifact USING btree (run_id, node_id, visit, attempt) WHERE (kind = 'session_log'::text);
CREATE INDEX run_artifact_run_idx ON public.run_artifact USING btree (run_id, created_at);

CREATE UNIQUE INDEX run_input_run_name ON public.run_input USING btree (run_id, name) WHERE (state = 'bound'::text);
CREATE UNIQUE INDEX run_input_run_position ON public.run_input USING btree (run_id, "position") WHERE (state = 'bound'::text);
CREATE INDEX run_input_staged_idx ON public.run_input USING btree (created_at) WHERE (state = 'staged'::text);

CREATE INDEX run_node_expert_id_idx ON public.run_node USING btree (expert_id) WHERE (expert_id IS NOT NULL);
CREATE INDEX run_node_run_state_idx ON public.run_node USING btree (run_id, state);
CREATE UNIQUE INDEX run_node_task_id_key ON public.run_node USING btree (task_id) WHERE (task_id IS NOT NULL);

CREATE INDEX skill_category_code_idx ON public.skill USING btree (category_code);
CREATE INDEX skill_enabled_idx ON public.skill USING btree (enabled);
CREATE UNIQUE INDEX skill_name_lower_key ON public.skill USING btree (lower(name));
CREATE UNIQUE INDEX skill_slug_lower_key ON public.skill USING btree (lower(slug));
CREATE INDEX skill_updated_at_idx ON public.skill USING btree (updated_at DESC);
CREATE INDEX skill_version_idx ON public.skill USING btree (version);

CREATE INDEX skill_draft_expires_at_idx ON public.skill_draft USING btree (expires_at);
CREATE INDEX skill_draft_skill_id_idx ON public.skill_draft USING btree (skill_id);

CREATE INDEX skill_tag_tag_idx ON public.skill_tag USING btree (tag);

CREATE INDEX task_dispatched_at_idx ON public.task USING btree (dispatched_at) WHERE (state = 'dispatched'::text);
CREATE INDEX task_instance_state_idx ON public.task USING btree (instance_id, state);
CREATE INDEX task_queue_idx ON public.task USING btree (state, not_before, created_at);

CREATE INDEX tool_harness_id_idx ON public.tool USING btree (harness_id);
CREATE INDEX tool_kind_idx ON public.tool USING btree (kind);
CREATE UNIQUE INDEX tool_name_lower_key ON public.tool USING btree (lower(name));
CREATE INDEX tool_status_idx ON public.tool USING btree (status);
CREATE INDEX tool_updated_at_idx ON public.tool USING btree (updated_at DESC);

CREATE UNIQUE INDEX workflow_name_lower_key ON public.workflow USING btree (lower(name));
CREATE INDEX workflow_type_idx ON public.workflow USING btree (type);
CREATE INDEX workflow_updated_at_idx ON public.workflow USING btree (updated_at DESC);

CREATE INDEX workflow_expert_ref_expert_idx ON public.workflow_expert_ref USING btree (expert_id);

CREATE UNIQUE INDEX workflow_run_active_instance_key ON public.workflow_run USING btree (instance_id) WHERE (state = ANY (ARRAY['running'::text, 'waiting_confirm'::text, 'waiting_resume'::text]));
CREATE INDEX workflow_run_archive_idx ON public.workflow_run USING btree (archive_state) WHERE (archive_state = 'pending'::text);
CREATE INDEX workflow_run_harness_idx ON public.workflow_run USING btree (harness_id) WHERE (harness_id IS NOT NULL);
CREATE INDEX workflow_run_state_idx ON public.workflow_run USING btree (state);
CREATE INDEX workflow_run_workflow_idx ON public.workflow_run USING btree (workflow_id, created_at DESC);
CREATE INDEX workflow_run_workflow_ref_idx ON public.workflow_run USING btree (workflow_ref_id, created_at DESC);

insert into skill_category (code, label, position) values
  ('coding', '编码', 0),
  ('retrieval', '检索', 1),
  ('review', '审视', 2),
  ('testing', '测试', 3),
  ('process', '流程', 4),
  ('docs', '文档', 5)
on conflict (code) do nothing;

