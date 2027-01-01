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
const NEW_MIGRATION = "0010_external_interrupt_resume_and_pause.sql";
const CREATED_DATABASES: string[] = [];

function serverUrl(): URL {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit !== undefined && explicit !== "") return new URL(explicit);
  return new URL(process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:54329/agentflow");
}

function temporaryDatabaseUrl(label: string): { name: string; url: string } {
  const name = `agentflow_interrupt_resume_mig_${label}_${process.pid}_${Date.now().toString(36)}`;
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

const INSTANCE_ID = "0191f2f0-4400-7000-8000-000000000001";
const WAITING_RUN_ID = "0191f2f0-4400-7000-8000-000000000002";
const DONE_RUN_ID = "0191f2f0-4400-7000-8000-000000000003";
const LEGACY_TASK_ID = "0191f2f0-4400-7000-8000-000000000004";

/** 写入迁移前的存量行：只使用 0001–0009 既有列。 */
async function seedLegacyRows(db: DbHandle): Promise<void> {
  await db.query(
    `insert into instance (id, client_id, workspace_path)
     values ($1, 'legacy-client', '/work/legacy')`,
    [INSTANCE_ID],
  );
  await db.query(
    `insert into workflow_run
       (id, workflow_revision, graph_snapshot, intent_markdown, client_id, instance_id,
        workspace_path, task_space_path, state, outcome, current_node_id, archive_state,
        finished_at, workflow_ref_id, harness_ref_id, workflow_name, harness_name)
     values
       ($1, 1, '{}'::jsonb, '存量等待续跑', 'legacy-client', $2,
        '/work/legacy', '/work/legacy/task-space', 'waiting_resume', null, 'n1', 'none',
        null, $3, $4, '存量流程', '存量节点'),
       ($5, 1, '{}'::jsonb, '存量终态运行', 'legacy-client', $2,
        '/work/legacy', '/work/legacy/task-space', 'done', 'succeeded', 'n2', 'none',
        now(), $3, $4, '存量流程', '存量节点')`,
    [
      WAITING_RUN_ID,
      INSTANCE_ID,
      "0191f2f0-4400-7000-8000-000000000011",
      "0191f2f0-4400-7000-8000-000000000012",
      DONE_RUN_ID,
    ],
  );
  await db.query(
    `insert into task
       (id, instance_id, node_id, attempt, state, prompt, workspace_path, timeout_ms,
        skill_set, skill_set_digest, outcome, error, finished_at, task_space_path, resume_session_id)
     values
       ($1, $2, 'n1', 1, 'done', '存量超时任务', '/work/legacy', 60000,
        '{"digest":"legacy","packages":[]}'::jsonb, 'legacy-digest', 'failed',
        '{"class":"timeout","code":"timeout","message":"存量超时"}'::jsonb, now(),
        '/work/legacy/task-space', 'legacy-session')`,
    [LEGACY_TASK_ID, INSTANCE_ID],
  );
  await db.query(
    `insert into task_attempt (task_id, attempt, client_id, dispatched_at, settled_at, outcome)
     values ($1, 1, 'legacy-client', now(), now(), 'failed')`,
    [LEGACY_TASK_ID],
  );
  await db.query(
    `insert into run_node
       (run_id, node_id, visit, node_type, state, task_id, error, session_id)
     values
       ($1, 'n1', 1, 'agent', 'waiting_resume', $3,
        '{"code":"timeout","message":"存量超时"}'::jsonb, 'legacy-session'),
       ($2, 'n1', 1, 'agent', 'succeeded', null, null, null),
       ($2, 'n2', 1, 'agent', 'failed', null,
        '{"code":"prompt_failed","message":"旧失败"}'::jsonb, null)`,
    [WAITING_RUN_ID, DONE_RUN_ID, LEGACY_TASK_ID],
  );
}

async function columnInfo(
  db: DbHandle,
  table: string,
  columns: string[],
): Promise<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }[]> {
  return db.query(
    `select column_name, data_type, is_nullable, column_default
       from information_schema.columns
      where table_schema = 'public' and table_name = $1
        and column_name = any($2::text[])
      order by column_name`,
    [table, columns],
  );
}

describe("迁移 0010_external_interrupt_resume_and_pause", () => {
  test("存量库应用 0010：旧数据默认值正确、既有 waiting_resume 回填 timeout、终态不动、可重复执行", async () => {
    const legacyDirectory = await mkdtemp(join(tmpdir(), "agentflow-interrupt-legacy-migrations-"));
    try {
      for (const file of await readdir(MIGRATIONS)) {
        if (!file.endsWith(".sql") || file >= "0010") continue;
        await copyFile(join(MIGRATIONS, file), join(legacyDirectory, file));
      }
      await withTemporaryDatabase("legacy", async (db) => {
        const legacy = createMigrator({ db, directory: legacyDirectory });
        const legacyUp = await legacy.up();
        expect(legacyUp.applied).toHaveLength(9);
        expect(legacyUp.applied).not.toContain(NEW_MIGRATION);

        const beforeColumns = await db.query<{ table_name: string; column_name: string }>(
          `select table_name, column_name
             from information_schema.columns
            where table_schema = 'public'
              and (
                (table_name = 'run_node' and column_name in ('interrupt_kind', 'resume_count', 'resume_prompt'))
                or (table_name = 'task' and column_name in ('resume_prompt', 'pause_requested_at'))
                or (table_name = 'task_attempt' and column_name = 'resume_prompt')
              )`,
        );
        expect(beforeColumns).toEqual([]);

        await seedLegacyRows(db);

        const full = createMigrator({ db, directory: MIGRATIONS });
        const upgraded = await full.up();
        expect(upgraded.applied).toEqual([NEW_MIGRATION, "0011_remove_node_visit_limit.sql"]);
        expect(upgraded.skipped).toHaveLength(9);

        expect(await columnInfo(db, "run_node", ["interrupt_kind", "resume_count", "resume_prompt"])).toEqual([
          { column_name: "interrupt_kind", data_type: "text", is_nullable: "YES", column_default: null },
          { column_name: "resume_count", data_type: "integer", is_nullable: "NO", column_default: "0" },
          { column_name: "resume_prompt", data_type: "text", is_nullable: "YES", column_default: null },
        ]);
        expect(await columnInfo(db, "task", ["pause_requested_at", "resume_prompt"])).toEqual([
          {
            column_name: "pause_requested_at",
            data_type: "timestamp with time zone",
            is_nullable: "YES",
            column_default: null,
          },
          { column_name: "resume_prompt", data_type: "text", is_nullable: "YES", column_default: null },
        ]);
        expect(await columnInfo(db, "task_attempt", ["resume_prompt"])).toEqual([
          { column_name: "resume_prompt", data_type: "text", is_nullable: "YES", column_default: null },
        ]);

        const nodes = await db.query<{
          run_id: string;
          node_id: string;
          state: string;
          interrupt_kind: string | null;
          resume_count: number;
          resume_prompt: string | null;
        }>(
          `select run_id, node_id, state, interrupt_kind, resume_count, resume_prompt
             from run_node
            order by run_id, node_id`,
        );
        expect(nodes).toEqual([
          {
            run_id: WAITING_RUN_ID,
            node_id: "n1",
            state: "waiting_resume",
            interrupt_kind: "timeout",
            resume_count: 0,
            resume_prompt: null,
          },
          {
            run_id: DONE_RUN_ID,
            node_id: "n1",
            state: "succeeded",
            interrupt_kind: null,
            resume_count: 0,
            resume_prompt: null,
          },
          {
            run_id: DONE_RUN_ID,
            node_id: "n2",
            state: "failed",
            interrupt_kind: null,
            resume_count: 0,
            resume_prompt: null,
          },
        ]);

        const legacyTask = await db.one<Record<string, unknown>>(
          `select state, outcome, error, resume_prompt, pause_requested_at, prompt
             from task where id = $1`,
          [LEGACY_TASK_ID],
        );
        expect(legacyTask).toEqual({
          state: "done",
          outcome: "failed",
          error: { class: "timeout", code: "timeout", message: "存量超时" },
          resume_prompt: null,
          pause_requested_at: null,
          prompt: "存量超时任务",
        });
        expect(
          await db.one<Record<string, unknown>>(
            "select resume_prompt from task_attempt where task_id = $1 and attempt = 1",
            [LEGACY_TASK_ID],
          ),
        ).toEqual({ resume_prompt: null });

        const again = await full.up();
        expect(again.applied).toEqual([]);
        expect(again.skipped).toHaveLength(11);
      });
    } finally {
      await rm(legacyDirectory, { recursive: true, force: true });
    }
  });

  test("check 约束拒绝非法 interrupt_kind、负 resume_count、空/超长 resume_prompt，并接受边界值", async () => {
    await withTemporaryDatabase("constraints", async (db) => {
      const migrator = createMigrator({ db, directory: MIGRATIONS });
      expect((await migrator.up()).applied).toContain(NEW_MIGRATION);
      await seedLegacyRows(db);

      async function expectConstraintError(
        label: string,
        sql: string,
        params: unknown[],
        constraint: string,
      ): Promise<void> {
        const error = await db.query(sql, params).catch((e) => e);
        expect(String(error), label).toContain(constraint);
      }

      // interrupt_kind 只允许闭集三值（含新值可用）。
      await expectConstraintError(
        "非法 interrupt_kind",
        "update run_node set interrupt_kind = $3 where run_id = $1 and node_id = $2",
        [WAITING_RUN_ID, "n1", "bogus"],
        "run_node_interrupt_kind_check",
      );
      for (const kind of ["timeout", "external", "manual_pause"]) {
        await db.query("update run_node set interrupt_kind = $3 where run_id = $1 and node_id = $2", [
          WAITING_RUN_ID,
          "n1",
          kind,
        ]);
      }

      // resume_count 非负。
      await expectConstraintError(
        "负 resume_count",
        "update run_node set resume_count = $3 where run_id = $1 and node_id = $2",
        [WAITING_RUN_ID, "n1", -1],
        "run_node_resume_count_check",
      );
      await db.query("update run_node set resume_count = 3 where run_id = $1 and node_id = $2", [
        WAITING_RUN_ID,
        "n1",
      ]);

      // resume_prompt 长度：1 字符到 16384 UTF-8 字节。
      const resumePromptCases: { table: string; constraint: string; keySql: string; keyParams: unknown[] }[] = [
        {
          table: "run_node",
          constraint: "run_node_resume_prompt_check",
          keySql: "update run_node set resume_prompt = $3 where run_id = $1 and node_id = $2",
          keyParams: [WAITING_RUN_ID, "n1"],
        },
        {
          table: "task",
          constraint: "task_resume_prompt_check",
          keySql: "update task set resume_prompt = $2 where id = $1",
          keyParams: [LEGACY_TASK_ID],
        },
        {
          table: "task_attempt",
          constraint: "task_attempt_resume_prompt_check",
          keySql: "update task_attempt set resume_prompt = $3 where task_id = $1 and attempt = $2",
          keyParams: [LEGACY_TASK_ID, 1],
        },
      ];
      for (const item of resumePromptCases) {
        await expectConstraintError(
          `${item.table} 空串`,
          item.keySql,
          [...item.keyParams, ""],
          item.constraint,
        );
        await expectConstraintError(
          `${item.table} 16385 字节`,
          item.keySql,
          [...item.keyParams, "a".repeat(16385)],
          item.constraint,
        );
        await expectConstraintError(
          `${item.table} 多字节 16386 字节`,
          item.keySql,
          [...item.keyParams, "中".repeat(5462)],
          item.constraint,
        );
        await db.query(item.keySql, [...item.keyParams, "a".repeat(16384)]);
        await db.query(item.keySql, [...item.keyParams, "中文提示"]);
        await db.query(item.keySql, [...item.keyParams, null]);
      }

      // 暂停时间列可写入并清空。
      await db.query("update task set pause_requested_at = now() where id = $1", [LEGACY_TASK_ID]);
      expect(
        (await db.one<{ paused: boolean }>(
          "select pause_requested_at is not null as paused from task where id = $1",
          [LEGACY_TASK_ID],
        ))?.paused,
      ).toBe(true);
      await db.query("update task set pause_requested_at = null where id = $1", [LEGACY_TASK_ID]);
    });
  });
});
