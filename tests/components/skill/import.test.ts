import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeTestDb, getTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createFileStore, systemClock, uuidv7Ids } from "../../../src/core/platform/index.ts";
import type { FileStore } from "../../../src/core/kernel/index.ts";
import { createSkillImportService } from "../../../src/components/skill/import.ts";
import {
  buildSkillPackage,
  parseSkillMarkdown,
  readSkillPackage,
} from "../../../src/components/skill/package.ts";
import { seedAll } from "../../../scripts/seed.ts";

let db: Awaited<ReturnType<typeof getTestDb>>;
let store: FileStore;
const directories: string[] = [];

const PACKAGE = buildSkillPackage({
  name: "imported-skill",
  description: "从既有包导入的技能",
  version: "v2.3",
  body: "## 适用场景\n\n导入测试。",
  files: [
    { path: "scripts/run.sh", data: new TextEncoder().encode("echo imported") },
  ],
});

beforeAll(async () => {
  db = await getTestDb();
});

beforeEach(async () => {
  await resetBusinessData();
  const directory = await mkdtemp(join(tmpdir(), "agentflow-skill-import-"));
  directories.push(directory);
  store = createFileStore(join(directory, "skills"));
  await seedAll(db, store);
});

afterAll(async () => {
  await closeTestDb();
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function service() {
  return createSkillImportService({
    db,
    store,
    clock: systemClock,
    ids: uuidv7Ids,
    actor: "tester",
  });
}

describe("Skill 包导入", () => {
  test("inspectPackage 返回包内 slug、描述、版本与文件清单", async () => {
    const info = await service().inspectPackage(PACKAGE);
    expect(info.slug).toBe("imported-skill");
    expect(info.description).toBe("从既有包导入的技能");
    expect(info.version).toBe("v2.3");
    expect(info.files.map((file) => file.path)).toEqual([
      "SKILL.md",
      "scripts/run.sh",
    ]);
    expect(info.files[1]!.size).toBe(13);
  });

  test("importPackage 保留包内版本与启停，写入标签与原包字节", async () => {
    const result = await service().importPackage({
      package: PACKAGE,
      name: "导入技能",
      categoryCode: "coding",
      tags: ["导入", "导入", "测试"],
      enabled: false,
    });
    expect(result).toMatchObject({
      name: "导入技能",
      slug: "imported-skill",
      version: "v2.3",
      revision: 1,
    });

    const row = await db.one<{
      id: string;
      name: string;
      slug: string;
      version: string;
      enabled: boolean;
      revision: number;
      description: string;
      package_key: string;
    }>(
      "select id, name, slug, version, enabled, revision, description, package_key from skill where id = $1",
      [result.id],
    );
    expect(row).toMatchObject({
      name: "导入技能",
      slug: "imported-skill",
      version: "v2.3",
      enabled: false,
      revision: 1,
      description: "从既有包导入的技能",
    });

    const tags = await db.query<{ tag: string }>(
      "select tag from skill_tag where skill_id = $1 order by position",
      [result.id],
    );
    expect(tags.map((item) => item.tag)).toEqual(["导入", "测试"]);

    const stored = await store.get(`packages/${row!.package_key}`);
    const bytes = new Uint8Array(await new Response(stored).arrayBuffer());
    expect(readSkillPackage(bytes).map((entry) => entry.path)).toEqual([
      "SKILL.md",
      "scripts/run.sh",
    ]);
  });

  test("slug 覆盖时按新 slug 重建包，正文、版本与附件保留", async () => {
    const result = await service().importPackage({
      package: PACKAGE,
      name: "导入技能",
      slug: "imported-skill-2",
      categoryCode: "coding",
    });
    expect(result.slug).toBe("imported-skill-2");
    expect(result.version).toBe("v2.3");

    const row = await db.one<{ package_key: string }>(
      "select package_key from skill where id = $1",
      [result.id],
    );
    const stored = await store.get(`packages/${row!.package_key}`);
    const entries = readSkillPackage(
      new Uint8Array(await new Response(stored).arrayBuffer()),
    );
    const parsed = parseSkillMarkdown(new TextDecoder().decode(entries[0]!.data));
    expect(parsed).toMatchObject({
      name: "imported-skill-2",
      version: "v2.3",
      description: "从既有包导入的技能",
    });
    expect(parsed.body).toContain("导入测试");
    expect(entries.map((entry) => entry.path)).toEqual([
      "SKILL.md",
      "scripts/run.sh",
    ]);
  });

  test("名称或 slug 冲突、分类不存在与非法包被拒绝", async () => {
    const slugConflict = buildSkillPackage({
      name: "arch-design-spec",
      description: "冲突",
      version: "v1.0",
      body: "",
    });
    await expect(
      service().importPackage({
        package: slugConflict,
        name: "不冲突的名字",
        categoryCode: "coding",
      }),
    ).rejects.toMatchObject({
      code: "name_conflict",
      details: { field: "slug" },
    });

    const nameConflict = buildSkillPackage({
      name: "new-slug",
      description: "冲突",
      version: "v1.0",
      body: "",
    });
    await expect(
      service().importPackage({
        package: nameConflict,
        name: "架构设计规格",
        categoryCode: "coding",
      }),
    ).rejects.toMatchObject({
      code: "name_conflict",
      details: { field: "name" },
    });

    await expect(
      service().importPackage({
        package: nameConflict,
        name: "唯一名字",
        categoryCode: "missing",
      }),
    ).rejects.toMatchObject({ code: "validation_error" });

    await expect(service().inspectPackage(new Uint8Array([1, 2, 3]))).rejects.toMatchObject({
      code: "validation_error",
    });
  });
});
