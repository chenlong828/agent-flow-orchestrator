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

const MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/markdown",
  "application/zip",
  "application/octet-stream",
] as const;

function serverUrl(): URL {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit !== undefined && explicit !== "") return new URL(explicit);
  return new URL(process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:54329/agentflow");
}

function temporaryDatabaseUrl(label: string): { name: string; url: string } {
  const name = `agentflow_input_mig_${label}_${process.pid}_${Date.now().toString(36)}`;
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

function rowId(index: number): string {
  return `0191f2f0-4000-7000-8000-${String(index).padStart(12, "0")}`;
}

afterAll(async () => {
  for (const name of CREATED_DATABASES) await dropTemporaryDatabase(name);
});

describe("迁移 0008_run_input_media_types", () => {
  test("空库执行全部迁移：含 0008，run_input 约束接受 7 类媒体类型并拒绝其他值", async () => {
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

      const definition = await db.query<{ def: string }>(
        `select pg_get_constraintdef(oid) as def
           from pg_constraint
          where conname = 'run_input_media_type_check'`,
      );
      expect(definition).toHaveLength(1);
      for (const mediaType of MEDIA_TYPES) {
        expect(definition[0]?.def).toContain(mediaType);
      }

      for (let index = 0; index < MEDIA_TYPES.length; index += 1) {
        await db.query(
          `insert into run_input
             (id, run_id, position, name, media_type, size_bytes, sha256, store_key, state, bound_at)
           values ($1, null, null, $2, $3, 1, $4, $5, 'staged', null)`,
          [
            rowId(index + 1),
            `file-${index + 1}`,
            MEDIA_TYPES[index],
            "0".repeat(64),
            `inputs/${rowId(index + 1)}`,
          ],
        );
      }
      const rows = await db.query<{ media_type: string }>(
        "select media_type from run_input order by media_type",
      );
      expect(rows.map((row) => row.media_type)).toEqual([...MEDIA_TYPES].sort());

      const invalid = await db
        .query(
          `insert into run_input
             (id, run_id, position, name, media_type, size_bytes, sha256, store_key, state, bound_at)
           values ($1, null, null, 'bad', 'text/plain', 1, $2, $3, 'staged', null)`,
          [rowId(99), "0".repeat(64), `inputs/${rowId(99)}`],
        )
        .catch((error) => error);
      expect(String(invalid)).toContain("run_input_media_type_check");
    });
  });

  test("存量库（0001–0007 + 既有图片初始资料）应用 0008 保留历史数据并允许新附件类型", async () => {
    const legacyDirectory = await mkdtemp(join(tmpdir(), "agentflow-input-legacy-migrations-"));
    try {
      for (const file of await readdir(MIGRATIONS)) {
        if (!file.endsWith(".sql") || file >= "0008") continue;
        await copyFile(join(MIGRATIONS, file), join(legacyDirectory, file));
      }
      await withTemporaryDatabase("legacy", async (db) => {
        const legacy = createMigrator({ db, directory: legacyDirectory });
        expect((await legacy.up()).applied).toHaveLength(7);

        for (let index = 0; index < 4; index += 1) {
          await db.query(
            `insert into run_input
               (id, run_id, position, name, media_type, size_bytes, sha256, store_key, state, bound_at)
             values ($1, null, null, $2, $3, 10, $4, $5, 'staged', null)`,
            [
              rowId(index + 1),
              `legacy-${index + 1}.png`,
              MEDIA_TYPES[index],
              "0".repeat(64),
              `inputs/${rowId(index + 1)}`,
            ],
          );
        }
        const legacyAttachment = await db
          .query(
            `insert into run_input
               (id, run_id, position, name, media_type, size_bytes, sha256, store_key, state, bound_at)
             values ($1, null, null, 'legacy.md', 'text/markdown', 10, $2, $3, 'staged', null)`,
            [rowId(20), "0".repeat(64), `inputs/${rowId(20)}`],
          )
          .catch((error) => error);
        expect(String(legacyAttachment)).toContain("run_input_media_type_check");

        const full = createMigrator({ db, directory: MIGRATIONS });
        const upgraded = await full.up();
        expect(upgraded.applied).toEqual([
          "0008_run_input_media_types.sql",
          "0009_harness_proxy.sql",
          "0010_external_interrupt_resume_and_pause.sql",
          "0011_remove_node_visit_limit.sql",
        ]);
        expect(upgraded.skipped).toHaveLength(7);

        const preserved = await db.query<{ name: string; media_type: string }>(
          "select name, media_type from run_input where id = any($1::uuid[]) order by id",
          [[rowId(1), rowId(2), rowId(3), rowId(4)]],
        );
        expect(preserved).toEqual([
          { name: "legacy-1.png", media_type: "image/png" },
          { name: "legacy-2.png", media_type: "image/jpeg" },
          { name: "legacy-3.png", media_type: "image/webp" },
          { name: "legacy-4.png", media_type: "image/gif" },
        ]);

        await db.query(
          `insert into run_input
             (id, run_id, position, name, media_type, size_bytes, sha256, store_key, state, bound_at)
           values ($1, null, null, 'legacy.md', 'text/markdown', 10, $2, $3, 'staged', null)`,
          [rowId(20), "0".repeat(64), `inputs/${rowId(20)}`],
        );
        await db.query(
          `insert into run_input
             (id, run_id, position, name, media_type, size_bytes, sha256, store_key, state, bound_at)
           values ($1, null, null, 'pack.zip', 'application/zip', 10, $2, $3, 'staged', null)`,
          [rowId(21), "0".repeat(64), `inputs/${rowId(21)}`],
        );
        await db.query(
          `insert into run_input
             (id, run_id, position, name, media_type, size_bytes, sha256, store_key, state, bound_at)
           values ($1, null, null, 'raw.bin', 'application/octet-stream', 10, $2, $3, 'staged', null)`,
          [rowId(22), "0".repeat(64), `inputs/${rowId(22)}`],
        );
        const newRows = await db.query<{ count: string }>(
          "select count(*) as count from run_input where media_type not like 'image/%'",
        );
        expect(Number(newRows[0]?.count)).toBe(3);

        const again = await full.up();
        expect(again.applied).toEqual([]);
        expect(again.skipped).toHaveLength(11);
      });
    } finally {
      await rm(legacyDirectory, { recursive: true, force: true });
    }
  });
});
