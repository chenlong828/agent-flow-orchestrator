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
const NEW_MIGRATION = "0011_remove_node_visit_limit.sql";
const CREATED_DATABASES: string[] = [];

function serverUrl(): URL {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit !== undefined && explicit !== "") return new URL(explicit);
  return new URL(process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:54329/agentflow");
}

function temporaryDatabaseUrl(label: string): { name: string; url: string } {
  const name = `agentflow_visit_limit_mig_${label}_${process.pid}_${Date.now().toString(36)}`;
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

afterAll(async () => {
  for (const name of CREATED_DATABASES) await dropTemporaryDatabase(name);
});

const INSTANCE_ID = "0191f2f0-4500-7000-8000-000000000001";
const RUN_ID = "0191f2f0-4500-7000-8000-000000000002";
const LEGACY_NODE_RUN_ID = "0191f2f0-4500-7000-8000-000000000003";

async function seedParentRows(db: DbHandle, runId = RUN_ID): Promise<void> {
  await db.query(
    `insert into instance (id, client_id, workspace_path)
     values ($1, 'mig-client', '/work/mig')
     on conflict (id) do nothing`,
    [INSTANCE_ID],
  );
  await db.query(
    `insert into workflow_run
       (id, workflow_revision, graph_snapshot, intent_markdown, client_id, instance_id,
        workspace_path, task_space_path, workflow_ref_id, harness_ref_id, workflow_name, harness_name)
     values ($1, 1, '{}'::jsonb, 'intent', 'mig-client', $2, '/work/mig', '/work/mig/task',
             $1, $1, 'flow', 'harness')`,
    [runId, INSTANCE_ID],
  );
}

async function constraintDef(db: DbHandle, name: string): Promise<string> {
  const rows = await db.query<{ def: string }>(
    `select pg_get_constraintdef(oid) as def
       from pg_constraint
      where conname = $1`,
    [name],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.def;
}

async function insertNode(db: DbHandle, runId: string, visit: number): Promise<void> {
  await db.query(
    `insert into run_node (run_id, node_id, visit, node_type, state)
     values ($1, 'n1', $2, 'agent', 'queued')`,
    [runId, visit],
  );
}

async function insertLogArtifact(
  db: DbHandle,
  id: string,
  runId: string,
  visit: number,
): Promise<void> {
  await db.query(
    `insert into run_artifact
       (id, run_id, node_id, visit, attempt, kind, store_key, size_bytes, sha256)
     values ($1, $2, 'n1', $3, 1, 'session_log', $4, 1, $5)`,
    [id, runId, visit, `log/${id}`, "0".repeat(64)],
  );
}

describe("迁移 0011_remove_node_visit_limit", () => {
  test("空库执行全部迁移：去掉 run_node/run_artifact 的 visit <= 100 上限，保留 visit >= 1", async () => {
    await withTemporaryDatabase("fresh", async (db) => {
      const migrator = createMigrator({ db, directory: MIGRATIONS });
      const result = await migrator.up();
      expect(result.applied).toContain(NEW_MIGRATION);

      for (const name of ["run_node_visit_check", "run_artifact_visit_check"]) {
        const def = await constraintDef(db, name);
        expect(def).not.toContain("100");
        expect(def).toContain("visit >= 1");
      }

      await seedParentRows(db);
      await insertNode(db, RUN_ID, 101);
      await insertLogArtifact(db, "0191f2f0-4500-7000-8000-000000000011", RUN_ID, 101);
      const stored = await db.query<{ visit: number }>(
        "select visit from run_node where run_id = $1 and node_id = 'n1'",
        [RUN_ID],
      );
      expect(stored).toEqual([{ visit: 101 }]);

      for (const visit of [0, -1]) {
        const nodeError = await insertNode(db, RUN_ID, visit).catch((error) => error);
        expect(String(nodeError)).toContain("run_node_visit_check");
        const artifactError = await insertLogArtifact(
          db,
          "0191f2f0-4500-7000-8000-000000000012",
          RUN_ID,
          visit,
        ).catch((error) => error);
        expect(String(artifactError)).toContain("run_artifact_visit_check");
      }
    });
  });

  test("存量库应用 0011：已有行保留，超过 100 的 visit 可写入，重复执行幂等跳过", async () => {
    const legacyDirectory = await mkdtemp(join(tmpdir(), "agentflow-visit-limit-legacy-"));
    try {
      for (const file of await readdir(MIGRATIONS)) {
        if (!file.endsWith(".sql") || file >= "0011") continue;
        await copyFile(join(MIGRATIONS, file), join(legacyDirectory, file));
      }
      await withTemporaryDatabase("legacy", async (db) => {
        const legacy = createMigrator({ db, directory: legacyDirectory });
        const legacyUp = await legacy.up();
        expect(legacyUp.applied).toHaveLength(10);
        expect(legacyUp.applied).not.toContain(NEW_MIGRATION);

        await seedParentRows(db, LEGACY_NODE_RUN_ID);
        await insertNode(db, LEGACY_NODE_RUN_ID, 1);
        const blocked = await insertNode(db, LEGACY_NODE_RUN_ID, 101).catch((error) => error);
        expect(String(blocked)).toContain("run_node_visit_check");
        const blockedArtifact = await insertLogArtifact(
          db,
          "0191f2f0-4500-7000-8000-000000000021",
          LEGACY_NODE_RUN_ID,
          101,
        ).catch((error) => error);
        expect(String(blockedArtifact)).toContain("run_artifact_visit_check");

        const full = createMigrator({ db, directory: MIGRATIONS });
        const upgraded = await full.up();
        expect(upgraded.applied).toEqual([NEW_MIGRATION]);
        expect(upgraded.skipped).toHaveLength(10);

        const preserved = await db.query<{ visit: number }>(
          "select visit from run_node where run_id = $1 and node_id = 'n1'",
          [LEGACY_NODE_RUN_ID],
        );
        expect(preserved).toEqual([{ visit: 1 }]);

        await insertNode(db, LEGACY_NODE_RUN_ID, 101);
        await insertLogArtifact(
          db,
          "0191f2f0-4500-7000-8000-000000000022",
          LEGACY_NODE_RUN_ID,
          101,
        );
        const visits = await db.query<{ visit: number }>(
          "select visit from run_node where run_id = $1 and node_id = 'n1' order by visit",
          [LEGACY_NODE_RUN_ID],
        );
        expect(visits).toEqual([{ visit: 1 }, { visit: 101 }]);

        const again = await full.up();
        expect(again.applied).toEqual([]);
        expect(again.skipped).toHaveLength(11);
      });
    } finally {
      await rm(legacyDirectory, { recursive: true, force: true });
    }
  });
});
