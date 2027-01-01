import { afterAll, describe, expect, test } from "bun:test";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDb,
  createMigrator,
  ensureDatabase,
  type DbHandle,
} from "../../src/core/platform/index.ts";

const MIGRATIONS = join(process.cwd(), "db", "migrations");
const CREATED_DATABASES: string[] = [];

function serverUrl(): URL {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit !== undefined && explicit !== "") return new URL(explicit);
  return new URL(process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:54329/agentflow");
}

function temporaryDatabaseUrl(label: string): { name: string; url: string } {
  const name = `agentflow_harness_proxy_mig_${label}_${process.pid}_${Date.now().toString(36)}`;
  const url = serverUrl();
  url.pathname = `/${name}`;
  return { name, url: url.toString() };
}

async function dropTemporaryDatabase(name: string): Promise<void> {
  const url = serverUrl();
  url.pathname = "/postgres";
  const admin = createDb(url.toString());
  try {
    await admin.query(`drop database if exists "${name}" with (force)`);
  } finally {
    await admin.close();
  }
}

async function withTemporaryDatabase<T>(
  label: string,
  fn: (db: DbHandle) => Promise<T>,
): Promise<T> {
  const { name, url } = temporaryDatabaseUrl(label);
  await ensureDatabase(url);
  CREATED_DATABASES.push(name);
  const db = createDb(url);
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}

const LEGACY_ID = "0191f2f0-4100-7000-8000-000000000001";
const VALID_ID = "0191f2f0-4100-7000-8000-000000000002";
const SECOND_ID = "0191f2f0-4100-7000-8000-000000000003";

function harnessTuple(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    kind: "container",
    address: "10.0.4.11:7801",
    access_mode: "agent",
    concurrency_max: 4,
    queue_policy: "fifo",
    ...extra,
  };
}

afterAll(async () => {
  for (const name of CREATED_DATABASES) await dropTemporaryDatabase(name);
});

describe("迁移 0009_harness_proxy", () => {
  test("TC-PRX-006 存量库应用 0009：旧数据代理列全为 NULL、约束可用、可重复执行", async () => {
    const legacyDirectory = await mkdtemp(join(tmpdir(), "agentflow-proxy-legacy-migrations-"));
    try {
      for (const file of await readdir(MIGRATIONS)) {
        if (!file.endsWith(".sql") || file >= "0009") continue;
        await copyFile(join(MIGRATIONS, file), join(legacyDirectory, file));
      }
      await withTemporaryDatabase("legacy", async (db) => {
        const legacy = createMigrator({ db, directory: legacyDirectory });
        const legacyUp = await legacy.up();
        expect(legacyUp.applied).toHaveLength(8);
        expect(legacyUp.applied).not.toContain("0009_harness_proxy.sql");

        const columnsBefore = await db.query<{ column_name: string }>(
          `select column_name from information_schema.columns
            where table_schema = 'public' and table_name = 'harness'
              and column_name like 'proxy_%'`,
        );
        expect(columnsBefore).toEqual([]);

        await db.query(
          `insert into harness (id, name, kind, address, access_mode, concurrency_max, queue_policy)
           values ($1, 'legacy-node', 'container', '10.0.4.11:7801', 'agent', 4, 'fifo')`,
          [LEGACY_ID],
        );

        const full = createMigrator({ db, directory: MIGRATIONS });
        const upgraded = await full.up();
        expect(upgraded.applied).toEqual([
          "0009_harness_proxy.sql",
          "0010_external_interrupt_resume_and_pause.sql",
          "0011_remove_node_visit_limit.sql",
        ]);
        expect(upgraded.skipped).toHaveLength(8);

        const columnsAfter = await db.query<{ column_name: string; data_type: string; is_nullable: string }>(
          `select column_name, data_type, is_nullable from information_schema.columns
            where table_schema = 'public' and table_name = 'harness'
              and column_name like 'proxy_%'
            order by column_name`,
        );
        expect(columnsAfter).toEqual([
          { column_name: "proxy_host", data_type: "text", is_nullable: "YES" },
          { column_name: "proxy_password", data_type: "text", is_nullable: "YES" },
          { column_name: "proxy_port", data_type: "integer", is_nullable: "YES" },
          { column_name: "proxy_type", data_type: "text", is_nullable: "YES" },
          { column_name: "proxy_username", data_type: "text", is_nullable: "YES" },
        ]);

        const legacyRow = await db.one<Record<string, unknown>>(
          `select proxy_type, proxy_host, proxy_port, proxy_username, proxy_password
             from harness where id = $1`,
          [LEGACY_ID],
        );
        expect(legacyRow).toEqual({
          proxy_type: null,
          proxy_host: null,
          proxy_port: null,
          proxy_username: null,
          proxy_password: null,
        });

        // 写入合法代理（无认证 / 有认证），并验证更新与清空可持久化。
        await db.query(
          `insert into harness
             (id, name, kind, address, access_mode, concurrency_max, queue_policy,
              proxy_type, proxy_host, proxy_port)
           values ($1, 'proxy-no-auth', 'container', '10.0.4.11:7801', 'agent', 4, 'fifo',
                   'http', '127.0.0.1', 8080)`,
          [VALID_ID],
        );
        await db.query(
          `insert into harness
             (id, name, kind, address, access_mode, concurrency_max, queue_policy,
              proxy_type, proxy_host, proxy_port, proxy_username, proxy_password)
           values ($1, 'proxy-auth', 'container', '10.0.4.11:7801', 'agent', 4, 'fifo',
                   'socks5', '::1', 1080, 'demo-user', 'proxy-pass-placeholder')`,
          [SECOND_ID],
        );
        const stored = await db.one<Record<string, unknown>>(
          `select proxy_type, proxy_host, proxy_port, proxy_username, proxy_password
             from harness where id = $1`,
          [SECOND_ID],
        );
        expect(stored).toEqual({
          proxy_type: "socks5",
          proxy_host: "::1",
          proxy_port: 1080,
          proxy_username: "demo-user",
          proxy_password: "proxy-pass-placeholder",
        });
        await db.query(
          `update harness set proxy_type = null, proxy_host = null, proxy_port = null,
             proxy_username = null, proxy_password = null where id = $1`,
          [SECOND_ID],
        );
        const cleared = await db.one<Record<string, unknown>>(
          `select proxy_type, proxy_host, proxy_port, proxy_username, proxy_password
             from harness where id = $1`,
          [SECOND_ID],
        );
        expect(cleared).toEqual({
          proxy_type: null,
          proxy_host: null,
          proxy_port: null,
          proxy_username: null,
          proxy_password: null,
        });

        const again = await full.up();
        expect(again.applied).toEqual([]);
        expect(again.skipped).toHaveLength(11);
      });
    } finally {
      await rm(legacyDirectory, { recursive: true, force: true });
    }
  });

  test("check 约束拒绝非法类型/空值/越界/不完整代理组合", async () => {
    await withTemporaryDatabase("constraints", async (db) => {
      const migrator = createMigrator({ db, directory: MIGRATIONS });
      expect((await migrator.up()).applied).toContain("0009_harness_proxy.sql");

      const cases: { label: string; columns: Record<string, unknown>; constraint: string }[] = [
        {
          label: "非法类型",
          columns: { proxy_type: "socks4", proxy_host: "127.0.0.1", proxy_port: 1080 },
          constraint: "harness_proxy_type_check",
        },
        {
          label: "空主机",
          columns: { proxy_type: "http", proxy_host: "", proxy_port: 8080 },
          constraint: "harness_proxy_host_check",
        },
        {
          label: "主机超长",
          columns: { proxy_type: "http", proxy_host: "a".repeat(256), proxy_port: 8080 },
          constraint: "harness_proxy_host_check",
        },
        {
          label: "端口为 0",
          columns: { proxy_type: "http", proxy_host: "127.0.0.1", proxy_port: 0 },
          constraint: "harness_proxy_port_check",
        },
        {
          label: "端口越界",
          columns: { proxy_type: "http", proxy_host: "127.0.0.1", proxy_port: 65536 },
          constraint: "harness_proxy_port_check",
        },
        {
          label: "用户名为空字符串",
          columns: {
            proxy_type: "http",
            proxy_host: "127.0.0.1",
            proxy_port: 8080,
            proxy_username: "",
            proxy_password: "p",
          },
          constraint: "harness_proxy_username_check",
        },
        {
          label: "口令超长",
          columns: {
            proxy_type: "http",
            proxy_host: "127.0.0.1",
            proxy_port: 8080,
            proxy_username: "demo-user",
            proxy_password: "p".repeat(256),
          },
          constraint: "harness_proxy_password_check",
        },
        {
          label: "缺 host/port",
          columns: { proxy_type: "http" },
          constraint: "harness_proxy_complete_check",
        },
        {
          label: "有用户名无口令",
          columns: {
            proxy_type: "http",
            proxy_host: "127.0.0.1",
            proxy_port: 8080,
            proxy_username: "demo-user",
          },
          constraint: "harness_proxy_complete_check",
        },
        {
          label: "有口令无用户名",
          columns: {
            proxy_type: "http",
            proxy_host: "127.0.0.1",
            proxy_port: 8080,
            proxy_password: "placeholder",
          },
          constraint: "harness_proxy_complete_check",
        },
        {
          label: "只有用户名/口令无类型",
          columns: {
            proxy_username: "demo-user",
            proxy_password: "placeholder",
          },
          constraint: "harness_proxy_complete_check",
        },
      ];

      for (const [index, item] of cases.entries()) {
        const tuple = harnessTuple(
          `0191f2f0-4100-7000-8000-${String(index + 10).padStart(12, "0")}`,
          `proxy-invalid-${index}`,
          item.columns,
        );
        const keys = Object.keys(tuple);
        const params = keys.map((key) => (tuple as Record<string, unknown>)[key]);
        const placeholders = keys.map((_, i) => `$${i + 1}`).join(", ");
        const error = await db
          .query(
            `insert into harness (${keys.map((key) => `"${key}"`).join(", ")})
             values (${placeholders})`,
            params,
          )
          .catch((e) => e);
        expect(String(error), item.label).toContain(item.constraint);
      }
    });
  });
});
