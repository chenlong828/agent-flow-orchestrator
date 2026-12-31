-- Harness 可选代理配置（REQ-0114）：所有列默认 NULL，兼容既有数据。
alter table "harness" add column "proxy_type" text;
alter table "harness" add column "proxy_host" text;
alter table "harness" add column "proxy_port" integer;
alter table "harness" add column "proxy_username" text;
alter table "harness" add column "proxy_password" text;

alter table "harness" add constraint "harness_proxy_type_check"
  CHECK (proxy_type IS NULL OR proxy_type = ANY (ARRAY['socks5'::text, 'http'::text]));
alter table "harness" add constraint "harness_proxy_host_check"
  CHECK (proxy_host IS NULL OR (char_length(proxy_host) >= 1 AND char_length(proxy_host) <= 255));
alter table "harness" add constraint "harness_proxy_port_check"
  CHECK (proxy_port IS NULL OR (proxy_port >= 1 AND proxy_port <= 65535));
alter table "harness" add constraint "harness_proxy_username_check"
  CHECK (proxy_username IS NULL OR (octet_length(proxy_username) >= 1 AND octet_length(proxy_username) <= 255));
alter table "harness" add constraint "harness_proxy_password_check"
  CHECK (proxy_password IS NULL OR (octet_length(proxy_password) >= 1 AND octet_length(proxy_password) <= 255));
alter table "harness" add constraint "harness_proxy_complete_check"
  CHECK (
    (proxy_type IS NULL AND proxy_host IS NULL AND proxy_port IS NULL AND proxy_username IS NULL AND proxy_password IS NULL)
    OR (
      proxy_type IS NOT NULL AND proxy_host IS NOT NULL AND proxy_port IS NOT NULL
      AND ((proxy_username IS NULL AND proxy_password IS NULL) OR (proxy_username IS NOT NULL AND proxy_password IS NOT NULL))
    )
  );
