import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { closeTestDb, getTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createFileStore, systemClock, uuidv7Ids } from "../../../src/core/platform/index.ts";
import type { FileStore, ReferenceGuard } from "../../../src/core/kernel/index.ts";
import { createSkillRead } from "../../../src/components/skill/read.ts";
import { createSkillImportService } from "../../../src/components/skill/import.ts";
import { createSkillSlugReader } from "../../../src/components/skill/slug-reader.ts";
import { createExpertRead, createExpertService } from "../../../src/components/expert/index.ts";
import {
  createWorkflowRead,
  createWorkflowService,
} from "../../../src/components/workflow/index.ts";
import { createWorkflowBundleService } from "../../../src/components/bundle/index.ts";
import { parseSkillMarkdown, readSkillPackage } from "../../../src/components/skill/package.ts";
import { seedAll } from "../../../scripts/seed.ts";

let db: Awaited<ReturnType<typeof getTestDb>>;
let store: FileStore;
let workflowId: string;
let workflowName: string;
const directories: string[] = [];
const guard: ReferenceGuard = { check: async () => [] };

beforeAll(async () => {
  db = await getTestDb();
});

beforeEach(async () => {
  await resetBusinessData();
  const directory = await mkdtemp(join(tmpdir(), "agentflow-bundle-"));
  directories.push(directory);
  store = createFileStore(join(directory, "skills"));
  await seedAll(db, store);
  const row = await db.one<{ id: string; name: string }>(
    `select w.id, w.name
     from workflow w
     join workflow_expert_ref r on r.workflow_id = w.id
     group by w.id, w.name
     order by w.name
     limit 1`,
  );
  if (row === null) throw new Error("种子缺少带专家的工作流");
  workflowId = row.id;
  workflowName = row.name;
});

afterAll(async () => {
  await closeTestDb();
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function workflowService() {
  return createWorkflowService({
    db,
    clock: systemClock,
    ids: uuidv7Ids,
    actor: "tester",
    expertStatus: createExpertRead({ db }),
    guard,
  });
}

function bundleService() {
  const expertRead = createExpertRead({ db });
  const skillRead = createSkillRead(db, store);
  return createWorkflowBundleService({
    workflow: workflowService(),
    experts: expertRead,
    expertService: createExpertService({
      db,
      clock: systemClock,
      ids: uuidv7Ids,
      actor: "tester",
      guard,
      skillSlugs: createSkillSlugReader({ db }),
    }),
    skills: skillRead,
    skillImport: createSkillImportService({
      db,
      store,
      clock: systemClock,
      ids: uuidv7Ids,
      actor: "tester",
    }),
    clock: systemClock,
    actor: "tester",
  });
}

function manifestOf(data: Uint8Array): {
  bundleVersion: number;
  workflow: {
    name: string;
    graph: { nodes: { resetContextOnReentry?: unknown; [key: string]: unknown }[] };
  };
  experts: { key: string; name: string; skillKeys: string[] }[];
  skills: { key: string; name: string; slug: string; package: string }[];
} {
  const entries = unzipSync(data);
  const bytes = entries["manifest.json"];
  if (bytes === undefined) throw new Error("缺少 manifest");
  return JSON.parse(new TextDecoder().decode(bytes));
}

describe("工作流整体包导出", () => {
  test("导出闭包：图用 expertKey、Skill 去重并带原包", async () => {
    const service = bundleService();
    const exported = await service.exportBundle(workflowId);
    const manifest = manifestOf(exported.data);
    const entries = unzipSync(exported.data);

    expect(exported.workflowName).toBe(workflowName);
    expect(manifest.bundleVersion).toBe(1);
    expect(manifest.workflow.name).toBe(workflowName);
    expect(manifest.workflow.graph.nodes.length).toBeGreaterThan(0);
    expect(manifest.workflow.graph.nodes.some((node) => "expertId" in node)).toBe(false);
    expect(manifest.workflow.graph.nodes.some((node) => typeof node.expertKey === "string")).toBe(
      true,
    );

    const skillKeys = manifest.skills.map((skill) => skill.key);
    expect(new Set(skillKeys).size).toBe(skillKeys.length);
    for (const skill of manifest.skills) {
      expect(entries[skill.package]?.byteLength ?? 0).toBeGreaterThan(0);
    }
    const referenced = new Set(manifest.experts.flatMap((expert) => expert.skillKeys));
    expect([...referenced].sort()).toEqual([...skillKeys].sort());
  });
});

describe("工作流整体包导入", () => {
  test("导入空环境：图/ID 不变，专家绑定与 Skill 版本保留", async () => {
    const service = bundleService();
    const exported = await service.exportBundle(workflowId);
    const manifest = manifestOf(exported.data);
    const source = await createWorkflowRead({ db }).get(workflowId);

    await resetBusinessData();
    const imported = await service.importBundle(exported.data);

    expect(imported.workflowName).toBe(workflowName);
    expect(imported.created.skills).toHaveLength(manifest.skills.length);
    expect(imported.created.experts).toHaveLength(manifest.experts.length);

    const detail = await createWorkflowRead({ db }).get(imported.workflowId);
    expect(detail.graph.stages).toEqual(source.graph.stages);
    expect(detail.graph.nodes.map((node) => node.id)).toEqual(
      source.graph.nodes.map((node) => node.id),
    );
    expect(detail.graph.edges).toEqual(source.graph.edges);
    expect(detail.graph.nodes.every((node) => node.type === "confirm" || node.expertId !== null)).toBe(
      true,
    );

    const skillRead = createSkillRead(db, store);
    for (const skill of manifest.skills) {
      const created = imported.created.skills.find((item) => item.key === skill.key);
      expect(created?.name).toBe(skill.name);
      const detailSkill = await skillRead.get(created!.id);
      expect(detailSkill.slug).toBe(skill.slug);
      expect(detailSkill.name).toBe(skill.name);
      const pkg = await skillRead.getPackage(created!.id);
      const parsed = parseSkillMarkdown(
        new TextDecoder().decode(readSkillPackage(pkg.data)[0]!.data),
      );
      expect(parsed.name).toBe(skill.slug);
    }

    const importedExpertIds = await db.query<{ id: string }>(
      "select id from expert order by name",
    );
    expect(importedExpertIds).toHaveLength(manifest.experts.length);
  });

  test("重复导入：工作流/专家/Skill 名称加后缀，已有资产不变", async () => {
    const service = bundleService();
    const exported = await service.exportBundle(workflowId);
    await resetBusinessData();
    const first = await service.importBundle(exported.data);
    const firstSkill = await db.one<{ name: string; slug: string }>(
      "select name, slug from skill where id = $1",
      [first.created.skills[0]!.id],
    );

    const again = await service.importBundle(exported.data);
    expect(again.workflowName).toBe(`${workflowName} (2)`);
    expect(again.created.skills[0]!.name).toBe(`${firstSkill!.name} (2)`);
    expect(again.created.skills[0]!.slug).toBe(`${firstSkill!.slug}-2`);

    const firstStill = await db.one<{ name: string; slug: string }>(
      "select name, slug from skill where id = $1",
      [first.created.skills[0]!.id],
    );
    expect(firstStill).toEqual(firstSkill);
  });

  test("resetContextOnReentry 整体包往返保留，旧包缺字段按 false 导入", async () => {
    const expert = await db.one<{ id: string }>(
      "select id from expert where enabled = true order by name limit 1",
    );
    if (expert === null) throw new Error("种子缺少专家");
    const created = await workflowService().create({
      name: "重入重置打包",
      type: "研发",
      description: "",
      graph: {
        stages: [{ id: "s1", name: "阶段" }],
        nodes: [
          {
            id: "n1",
            type: "start",
            name: "开始",
            stageId: "s1",
            expertId: expert.id,
            resetContextOnReentry: true,
          },
          {
            id: "n2",
            type: "confirm",
            name: "确认",
            stageId: "s1",
            expertId: null,
            resetContextOnReentry: false,
          },
          {
            id: "n3",
            type: "end",
            name: "结束",
            stageId: "s1",
            expertId: expert.id,
            resetContextOnReentry: false,
          },
        ],
        edges: [
          { id: "e1", from: "n1", to: "n2", kind: "seq" },
          { id: "e2", from: "n2", to: "n3", kind: "seq" },
        ],
      },
    });
    const service = bundleService();
    const exported = await service.exportBundle(created.id);
    const manifest = manifestOf(exported.data);
    expect(manifest.workflow.graph.nodes.map((node) => node.resetContextOnReentry)).toEqual([
      true,
      false,
      false,
    ]);

    await resetBusinessData();
    const imported = await service.importBundle(exported.data);
    const detail = await createWorkflowRead({ db }).get(imported.workflowId);
    expect(detail.graph.nodes.map((node) => node.resetContextOnReentry)).toEqual([
      true,
      false,
      false,
    ]);

    const entries = unzipSync(exported.data);
    const legacyManifest = manifestOf(exported.data);
    for (const node of legacyManifest.workflow.graph.nodes) delete node.resetContextOnReentry;
    entries["manifest.json"] = new TextEncoder().encode(JSON.stringify(legacyManifest));
    const legacyImported = await service.importBundle(zipSync(entries));
    const legacyDetail = await createWorkflowRead({ db }).get(legacyImported.workflowId);
    expect(legacyDetail.graph.nodes.every((node) => node.resetContextOnReentry === false)).toBe(
      true,
    );
  });

  test("非法 manifest 返回 400 且不写入", async () => {
    const service = bundleService();
    const exported = await service.exportBundle(workflowId);
    const entries = unzipSync(exported.data);
    const manifest = manifestOf(exported.data) as unknown as Record<string, unknown>;
    manifest.extra = true;
    entries["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest));
    const tampered = zipSync(entries);

    const before = await db.one<{ total: number }>(
      "select count(*)::int as total from workflow",
    );
    await expect(service.importBundle(tampered)).rejects.toMatchObject({
      code: "validation_error",
    });
    const after = await db.one<{ total: number }>(
      "select count(*)::int as total from workflow",
    );
    expect(after!.total).toBe(before!.total);
  });
});
