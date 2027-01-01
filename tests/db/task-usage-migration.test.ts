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
  const name = `agentflow_usage_mig_${label}_${process.pid}_${Date.now().toString(36)}`;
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
  fn: (db: DbHandle, name: string) => Promise<T>,
): Promise<T> {
  const { name, url } = temporaryDatabaseUrl(label);
  await ensureDatabase(url);
  CREATED_DATABASES.push(name);
  const db = createDb(url);
  try {
    return await fn(db, name);
  } finally {
    await db.close();
  }
}

afterAll(async () => {
  for (const name of CREATED_DATABASES) await dropTemporaryDatabase(name);
});

describe("迁移 0007_task_usage", () => {
  test("空库执行全部迁移：包含 0007，task_usage 为空且无历史回填", async () => {
    await withTemporaryDatabase("fresh", async (db) => {
      const migrator = createMigrator({ db, directory: MIGRATIONS });
      const result = await migrator.up();
      expect(result.applied).toEqual([
        "0001_baseline.sql",
        "0002_run_hidden.sql",
        "0003_workspace.sql",
        "0004_workspace_run_scheduling.sql",
        "0005_drop_active_run_index.sql",
        "0006_predefined_tasks.sql",
        "0007_task_usage.sql",
        "0008_run_input_media_types.sql",
        "0009_harness_proxy.sql",
        "0010_external_interrupt_resume_and_pause.sql",
        "0011_remove_node_visit_limit.sql",
      ]);
      expect(result.skipped).toEqual([]);
      const rows = await db.query<{ count: string }>("select count(*) as count from task_usage");
      expect(Number(rows[0]?.count)).toBe(0);
    });
  });

  test("存量库（0001–0006 + 既有数据）应用 0007/0008 不破坏数据，重复执行幂等跳过", async () => {
    const legacyDirectory = await mkdtemp(join(tmpdir(), "agentflow-legacy-migrations-"));
    try {
      for (const file of await readdir(MIGRATIONS)) {
        if (!file.endsWith(".sql") || file >= "0007") continue;
        await copyFile(join(MIGRATIONS, file), join(legacyDirectory, file));
      }
      await withTemporaryDatabase("stock", async (db) => {
        const legacy = await createMigrator({ db, directory: legacyDirectory });
        await legacy.up();
        const stock = await db.query<{ id: string }>(
          `insert into workspace (id, client_id, name, path)
           values ('0191f2f0-1111-7000-8000-0000000000aa', 'stock-client', '存量工作区', '/workspace/stock')
           returning id`,
        );
        expect(stock).toHaveLength(1);
        const before = await db.query<{ table_name: string }>(
          `select table_name from information_schema.tables
            where table_schema = 'public' and table_name = 'task_usage'`,
        );
        expect(before).toEqual([]);

        const full = createMigrator({ db, directory: MIGRATIONS });
        const upgraded = await full.up();
        expect(upgraded.applied).toEqual([
          "0007_task_usage.sql",
          "0008_run_input_media_types.sql",
          "0009_harness_proxy.sql",
          "0010_external_interrupt_resume_and_pause.sql",
          "0011_remove_node_visit_limit.sql",
        ]);
        expect(upgraded.skipped).toHaveLength(6);

        const preserved = await db.query<{ name: string }>(
          "select name from workspace where id = '0191f2f0-1111-7000-8000-0000000000aa'",
        );
        expect(preserved).toEqual([{ name: "存量工作区" }]);
        const categories = await db.query<{ count: string }>("select count(*) as count from skill_category");
        expect(Number(categories[0]?.count)).toBe(6);
        const usage = await db.query<{ count: string }>("select count(*) as count from task_usage");
        expect(Number(usage[0]?.count)).toBe(0);

        const again = await full.up();
        expect(again.applied).toEqual([]);
        expect(again.skipped).toHaveLength(11);
      });
    } finally {
      await rm(legacyDirectory, { recursive: true, force: true });
    }
  });
});
