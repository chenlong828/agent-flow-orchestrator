-- 客户端工作区登记：按 client 归属的目录元数据；不存储目录内容。
-- 只加表，不改旧表。
create table "workspace" (
  "id" uuid not null,
  "client_id" text not null,
  "name" text not null,
  "path" text not null,
  "created_at" timestamp with time zone default now() not null,
  "created_by" text
);

alter table "workspace" add constraint "workspace_pkey" PRIMARY KEY (id);
alter table "workspace" add constraint "workspace_client_id_name_key" UNIQUE (client_id, name);
alter table "workspace" add constraint "workspace_client_id_path_key" UNIQUE (client_id, path);
alter table "workspace" add constraint "workspace_client_id_check" CHECK (char_length(client_id) >= 1 AND char_length(client_id) <= 64 AND client_id !~ '\s'::text);
alter table "workspace" add constraint "workspace_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 80);
alter table "workspace" add constraint "workspace_path_check" CHECK (char_length(path) >= 1 AND char_length(path) <= 1024 AND "left"(path, 1) = '/'::text);

CREATE INDEX workspace_client_id_idx ON public.workspace USING btree (client_id);
