import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeTestDb, getTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createFileStore, systemClock, uuidv7Ids } from "../../../src/core/platform/index.ts";
import { SkillMdTooLargeError, ValidationError, type FileStore } from "../../../src/core/kernel/index.ts";
import { createSkillImportService } from "../../../src/components/skill/import.ts";
import { sha256Hex } from "../../../src/components/skill/digest.ts";
import {
  SKILL_MD_LIMIT_BYTES,
  buildSkillMarkdown,
  parseSkillMarkdown,
  parseSkillMarkdownImport,
  readSkillPackage,
} from "../../../src/components/skill/package.ts";

let db: Awaited<ReturnType<typeof getTestDb>>;
let store: FileStore;
const directories: string[] = [];

const encoder = new TextEncoder();

function encode(text: string): Uint8Array {
  return encoder.encode(text);
}

function service(actor = "tester") {
  return createSkillImportService({
    db,
    store,
    clock: systemClock,
    ids: uuidv7Ids,
    actor,
  });
}

function validation(
  field: string,
  reason: string,
): {
  code: string;
  message: string;
  details: { field: string; reason: string };
} {
  return {
    code: "validation_error",
    message: `字段 ${field} 不合法：${reason}`,
    details: { field, reason },
  };
}

function expectSyncValidation(
  run: () => unknown,
  field: string,
  reason: string,
): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ValidationError);
  expect(caught).toMatchObject(validation(field, reason));
}

async function expectServiceValidation(
  promise: Promise<unknown>,
  field: string,
  reason: string,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ValidationError);
  expect(caught).toMatchObject(validation(field, reason));
}

async function expectTooLarge(
  promise: Promise<unknown>,
  actualBytes: number,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(SkillMdTooLargeError);
  expect(caught).toMatchObject({
    code: "skill_md_too_large",
    message: `SKILL.md 超过 ${SKILL_MD_LIMIT_BYTES} 字节`,
    details: { limitBytes: SKILL_MD_LIMIT_BYTES, actualBytes },
  });
}

async function storedPackageBytes(packageKey: string): Promise<Uint8Array> {
  const stream = await store.get(`packages/${packageKey}`);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function packageCount(): Promise<number> {
  return (await store.list("packages")).length;
}

async function skillCount(): Promise<number> {
  const row = await db.one<{ count: number }>("select count(*)::int as count from skill");
  return row?.count ?? 0;
}

beforeAll(async () => {
  db = await getTestDb();
});

beforeEach(async () => {
  await resetBusinessData();
  const directory = await mkdtemp(join(tmpdir(), "agentflow-skill-markdown-"));
  directories.push(directory);
  store = createFileStore(join(directory, "skills"));
});

afterAll(async () => {
  await closeTestDb();
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("SKILL.md 宽容解析（仅导入路径）", () => {
  test("接受双引号标量、未加引号标量、缺省 version、BOM/CRLF 与空正文", () => {
    expect(
      parseSkillMarkdownImport(
        [
          "---",
          'name: "quoted-skill"',
          'description: "带标点的描述"',
          'version: "v2.3"',
          "---",
          "## 用法",
          "",
          "步骤",
        ].join("\n"),
      ),
    ).toEqual({
      name: "quoted-skill",
      description: "带标点的描述",
      version: "v2.3",
      body: "## 用法\n\n步骤",
    });

    expect(
      parseSkillMarkdownImport(
        [
          "---",
          "name: imported-skill",
          "description: 从外部单文件导入的技能",
          "---",
          "## 适用场景",
          "",
          "内容",
        ].join("\n"),
      ),
    ).toEqual({
      name: "imported-skill",
      description: "从外部单文件导入的技能",
      version: "v1.0",
      body: "## 适用场景\n\n内容",
    });

    const crlf = [
      "\uFEFF---",
      "",
      "name: crlf-skill",
      "description: 从外部导入：支持中文，含 # 与冒号",
      "",
      "---",
      "",
      "## 正文",
      "内容",
      "",
    ].join("\r\n");
    expect(parseSkillMarkdownImport(crlf)).toEqual({
      name: "crlf-skill",
      description: "从外部导入：支持中文，含 # 与冒号",
      version: "v1.0",
      body: "## 正文\n内容",
    });

    expect(
      parseSkillMarkdownImport(
        [
          "---",
          'name: "escaped-skill"',
          'description: "说\\"明\\" \\\\ 路径"',
          'version: "v1.0"',
          "---",
        ].join("\n"),
      ).description,
    ).toBe('说"明" \\ 路径');

    expect(
      parseSkillMarkdownImport(
        ["---", "name: empty-body", "description: 空正文", "---", "", ""].join("\n"),
      ).body,
    ).toBe("");
    expect(
      parseSkillMarkdownImport(
        ["---", "name: key-space", "description : 空格键", "---", "正文"].join("\n"),
      ),
    ).toEqual({
      name: "key-space",
      description: "空格键",
      version: "v1.0",
      body: "正文",
    });
  });

  test("拒绝缺失/未闭合 frontmatter、未知键、重复键、标量与字段非法", () => {
    const cases: [string, string, string][] = [
      ["# 标题\n正文", "SKILL.md", "缺少 frontmatter"],
      [" ---\nname: a\ndescription: b\n---", "SKILL.md", "缺少 frontmatter"],
      ["---\nname: a\ndescription: b\n", "SKILL.md", "frontmatter 未闭合"],
      ["---\nname: a\ndescription: b\nlicense: MIT\n---", "frontmatter", "不允许的键：license"],
      [
        "---\nname: a\nname: b\ndescription: c\n---",
        "frontmatter",
        "重复的键：name",
      ],
      ["---\nname: a\nnot-a-pair\n---", "frontmatter", "无法解析行：not-a-pair"],
      ["---\n: value\n---", "frontmatter", "无法解析行：: value"],
      [
        "---\nname: 'single'\ndescription: b\n---",
        "frontmatter",
        "frontmatter 值只支持双引号标量或未加引号单行标量",
      ],
      [
        '---\nname: a\ndescription: "unclosed\n---',
        "frontmatter",
        "frontmatter 双引号标量未闭合",
      ],
      ["---\ndescription: b\n---", "frontmatter", "缺少 name"],
      ["---\nname: a\n---", "frontmatter", "缺少 description"],
      [
        "---\nname: a\ndescription: b\nversion: 1.0\n---",
        "version",
        "版本号不合法：1.0",
      ],
      ["---\nname: Bad_Slug\ndescription: b\n---", "name", "必须是 kebab-case（示例 workflow-init）"],
      ["---\nname: a\ndescription:   \n---", "description", "长度必须在 1 到 400 之间"],
      [
        `---\nname: a\ndescription: ${"x".repeat(401)}\n---`,
        "description",
        "长度必须在 1 到 400 之间",
      ],
    ];
    for (const [markdown, field, reason] of cases) {
      expectSyncValidation(() => parseSkillMarkdownImport(markdown), field, reason);
    }

    for (const invalidName of [
      "",
      "Foo",
      "foo_bar",
      "中文",
      "-foo",
      "foo-",
      "a--b",
      "a".repeat(65),
    ]) {
      expectSyncValidation(
        () =>
          parseSkillMarkdownImport(
            `---\nname: ${invalidName}\ndescription: 描述\n---`,
          ),
        "name",
        "必须是 kebab-case（示例 workflow-init）",
      );
    }

    for (const invalidVersion of ["1.0", "v1", "v1.0.0", "", "V1.0"]) {
      expectSyncValidation(
        () =>
          parseSkillMarkdownImport(
            `---\nname: a\ndescription: b\nversion: ${invalidVersion}\n---`,
          ),
        "version",
        `版本号不合法：${invalidVersion}`,
      );
    }
  });

  test("严格解析 parseSkillMarkdown 语义保持不变", () => {
    const raw = "---\nname: imported-skill\ndescription: 未加引号\n---\n正文";
    expectSyncValidation(
      () => parseSkillMarkdown(raw),
      "frontmatter",
      "frontmatter 值必须是双引号标量",
    );
    expectSyncValidation(
      () =>
        parseSkillMarkdown(
          '---\nname: "a"\ndescription: "b"\n---\n正文',
        ),
      "frontmatter",
      "必须包含 name/description/version",
    );
  });
});

describe("SkillImportService.importMarkdown", () => {
  test("宽容解析创建 v1.0 Skill、仅含 SKILL.md 的包，并保留 actor/启用/摘要", async () => {
    const markdown = [
      "---",
      "name: imported-skill",
      "description: 从外部单文件导入的技能",
      "---",
      "## 适用场景",
      "",
      "内容",
    ].join("\n");
    const result = await service("alice").importMarkdown({
      markdown: encode(markdown),
      categoryCode: "coding",
      tags: [" 规范 ", "导入", "规范"],
    });
    expect(result).toMatchObject({
      revision: 1,
      name: "imported-skill",
      slug: "imported-skill",
      version: "v1.0",
    });
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const row = await db.one<{
      name: string;
      slug: string;
      category_code: string;
      description: string;
      version: string;
      enabled: boolean;
      revision: number;
      package_key: string;
      package_digest: string;
      package_size: number;
      created_by: string;
      updated_by: string;
    }>(
      `select name, slug, category_code, description, version, enabled, revision,
              package_key, package_digest, package_size, created_by, updated_by
       from skill where id = $1`,
      [result.id],
    );
    expect(row).toMatchObject({
      name: "imported-skill",
      slug: "imported-skill",
      category_code: "coding",
      description: "从外部单文件导入的技能",
      version: "v1.0",
      enabled: true,
      revision: 1,
      created_by: "alice",
      updated_by: "alice",
    });
    const tags = await db.query<{ tag: string }>(
      "select tag from skill_tag where skill_id = $1 order by position",
      [result.id],
    );
    expect(tags.map((item) => item.tag)).toEqual(["规范", "导入"]);

    const bytes = await storedPackageBytes(row!.package_key);
    expect(row!.package_size).toBe(bytes.byteLength);
    expect(row!.package_digest).toBe(sha256Hex(bytes));
    const entries = readSkillPackage(bytes);
    expect(entries.map((entry) => entry.path)).toEqual(["SKILL.md"]);
    const parsed = parseSkillMarkdown(new TextDecoder().decode(entries[0]!.data));
    expect(parsed).toEqual({
      name: "imported-skill",
      description: "从外部单文件导入的技能",
      version: "v1.0",
      body: "## 适用场景\n\n内容\n",
    });
    expect(await packageCount()).toBe(1);
  });

  test("覆盖字段优先级、空白回落、版本保留与空正文", async () => {
    const overridden = await service().importMarkdown({
      markdown: encode(
        [
          "---",
          "name: fm-skill",
          "description: fm 描述",
          'version: "v2.3"',
          "---",
          "## 正文",
        ].join("\n"),
      ),
      categoryCode: "review",
      name: "  覆盖展示名  ",
      slug: "override-skill",
      description: "  覆盖描述  ",
      tags: ["导入"],
    });
    expect(overridden).toMatchObject({
      revision: 1,
      name: "覆盖展示名",
      slug: "override-skill",
      version: "v2.3",
    });
    const detail = await db.one<{
      name: string;
      slug: string;
      description: string;
      version: string;
      category_code: string;
      package_key: string;
    }>(
      `select name, slug, description, version, category_code, package_key
       from skill where id = $1`,
      [overridden.id],
    );
    expect(detail).toMatchObject({
      name: "覆盖展示名",
      slug: "override-skill",
      description: "覆盖描述",
      version: "v2.3",
      category_code: "review",
    });
    const entries = readSkillPackage(await storedPackageBytes(detail!.package_key));
    expect(parseSkillMarkdown(new TextDecoder().decode(entries[0]!.data))).toEqual({
      name: "override-skill",
      description: "覆盖描述",
      version: "v2.3",
      body: "## 正文\n",
    });

    const fallback = await service().importMarkdown({
      markdown: encode(
        [
          "---",
          "name: fallback-skill",
          "description: frontmatter 描述",
          "---",
        ].join("\n"),
      ),
      categoryCode: "docs",
      name: "   ",
      slug: "",
      description: "   ",
    });
    expect(fallback).toMatchObject({
      revision: 1,
      name: "fallback-skill",
      slug: "fallback-skill",
      version: "v1.0",
    });
    const fallbackRow = await db.one<{
      name: string;
      slug: string;
      description: string;
      package_key: string;
    }>(
      "select name, slug, description, package_key from skill where id = $1",
      [fallback.id],
    );
    expect(fallbackRow).toMatchObject({
      name: "fallback-skill",
      slug: "fallback-skill",
      description: "frontmatter 描述",
    });
    const fallbackEntries = readSkillPackage(
      await storedPackageBytes(fallbackRow!.package_key),
    );
    const fallbackParsed = parseSkillMarkdown(
      new TextDecoder().decode(fallbackEntries[0]!.data),
    );
    expect(fallbackParsed.body).toBe("");
    const fallbackTags = await db.query<{ tag: string }>(
      "select tag from skill_tag where skill_id = $1",
      [fallback.id],
    );
    expect(fallbackTags).toEqual([]);
  });

  test("原始 16384 字节边界成功；原始/生成超限返回 422 语义", async () => {
    const header = [
      "---",
      'name: "edge-skill"',
      'description: "边界描述"',
      'version: "v1.0"',
      "---",
      "",
    ].join("\n");
    const headerBytes = encode(header).byteLength;
    const bodyLength = SKILL_MD_LIMIT_BYTES - headerBytes - 1;
    const raw = `---\nname: edge-skill\ndescription: 边界描述\n---\n${"x".repeat(bodyLength)}`;
    const rawBytes = encode(raw);
    expect(rawBytes.byteLength).toBeLessThanOrEqual(SKILL_MD_LIMIT_BYTES);
    expect(
      encode(
        buildSkillMarkdown({
          name: "edge-skill",
          description: "边界描述",
          version: "v1.0",
          body: "x".repeat(bodyLength),
        }),
      ).byteLength,
    ).toBe(SKILL_MD_LIMIT_BYTES);

    const edge = await service().importMarkdown({
      markdown: rawBytes,
      categoryCode: "coding",
    });
    expect(edge).toMatchObject({
      revision: 1,
      name: "edge-skill",
      slug: "edge-skill",
      version: "v1.0",
    });
    const row = await db.one<{ package_key: string }>(
      "select package_key from skill where id = $1",
      [edge.id],
    );
    const entries = readSkillPackage(await storedPackageBytes(row!.package_key));
    expect(entries[0]!.data.byteLength).toBe(SKILL_MD_LIMIT_BYTES);

    await expectTooLarge(
      service().importMarkdown({
        markdown: new Uint8Array(SKILL_MD_LIMIT_BYTES + 1),
        categoryCode: "coding",
      }),
      SKILL_MD_LIMIT_BYTES + 1,
    );

    const rawHeader = "---\nname: a\ndescription: b\n---\n";
    const rawHeaderBytes = encode(rawHeader).byteLength;
    const expandedBody = "x".repeat(SKILL_MD_LIMIT_BYTES - rawHeaderBytes);
    const rawAtLimit = rawHeader + expandedBody;
    expect(encode(rawAtLimit).byteLength).toBe(SKILL_MD_LIMIT_BYTES);
    const generatedPrefix = [
      "---",
      'name: "a"',
      'description: "b"',
      'version: "v1.0"',
      "---",
      "",
    ].join("\n");
    const generatedBytes =
      encode(generatedPrefix).byteLength + expandedBody.length + 1;
    expect(generatedBytes).toBeGreaterThan(SKILL_MD_LIMIT_BYTES);
    await expectTooLarge(
      service().importMarkdown({
        markdown: encode(rawAtLimit),
        categoryCode: "coding",
      }),
      generatedBytes,
    );
    expect(await skillCount()).toBe(1);
    expect(await packageCount()).toBe(1);
  });

  test("文件字节与覆盖字段/分类/标签错误映射，失败不写包不写库", async () => {
    const valid = encode(
      "---\nname: base-skill\ndescription: 基础描述\n---\n## 正文",
    );
    await expectServiceValidation(
      service().importMarkdown({ markdown: new Uint8Array(), categoryCode: "coding" }),
      "file",
      "文件不能为空",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: new Uint8Array([0xff, 0xfe]),
        categoryCode: "coding",
      }),
      "SKILL.md",
      "必须是 UTF-8",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: encode("---\nname: a\ndescription: b\nlicense: MIT\n---"),
        categoryCode: "coding",
      }),
      "frontmatter",
      "不允许的键：license",
    );
    await expectServiceValidation(
      service().importMarkdown({ markdown: valid, categoryCode: "" }),
      "categoryCode",
      "长度必须在 1 到 50 之间",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: "x".repeat(51),
      }),
      "categoryCode",
      "长度必须在 1 到 50 之间",
    );
    await expectServiceValidation(
      service().importMarkdown({ markdown: valid, categoryCode: "missing" }),
      "categoryCode",
      "分类不存在",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: "coding",
        name: "x".repeat(81),
      }),
      "name",
      "长度必须在 1 到 80 之间",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: "coding",
        slug: "Bad_Slug",
      }),
      "slug",
      "必须是 kebab-case（示例 workflow-init）",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: "coding",
        description: "x".repeat(401),
      }),
      "description",
      "长度必须在 1 到 400 之间",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: "coding",
        tags: ["规范", "   "],
      }),
      "tags",
      "标签不能为空",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: "coding",
        tags: [123 as unknown as string],
      }),
      "tags",
      "标签不能为空",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: "coding",
        name: new File(["x"], "name.txt", { type: "text/plain" }) as unknown as string,
      }),
      "name",
      "必须是字符串",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: "coding",
        slug: new File(["x"], "slug.txt", { type: "text/plain" }) as unknown as string,
      }),
      "slug",
      "必须是字符串",
    );
    await expectServiceValidation(
      service().importMarkdown({
        markdown: valid,
        categoryCode: new File(["x"], "cat.txt", { type: "text/plain" }) as unknown as string,
      }),
      "categoryCode",
      "必须是字符串",
    );
    expect(await skillCount()).toBe(0);
    expect(await packageCount()).toBe(0);
  });

  test("名称/系统标识冲突 409 语义且不覆盖已有 Skill，失败清理无孤儿包", async () => {
    const existing = await service().importMarkdown({
      markdown: encode(
        "---\nname: existing-skill\ndescription: 已有描述\nversion: v1.0\n---\n原正文",
      ),
      categoryCode: "coding",
      name: "Existing Name",
    });
    const existingRow = await db.one<{
      name: string;
      slug: string;
      description: string;
      version: string;
      revision: number;
      package_key: string;
      package_digest: string;
    }>(
      `select name, slug, description, version, revision, package_key, package_digest
       from skill where id = $1`,
      [existing.id],
    );
    expect(await packageCount()).toBe(1);
    expect(await skillCount()).toBe(1);

    const slugConflict = encode(
      "---\nname: existing-skill\ndescription: 冲突导入\n---\n新正文",
    );
    let caught: unknown;
    try {
      await service().importMarkdown({
        markdown: slugConflict,
        categoryCode: "coding",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "name_conflict",
      message: "系统标识 existing-skill 已存在",
      details: { field: "slug", value: "existing-skill" },
    });
    expect(await skillCount()).toBe(1);
    expect(await packageCount()).toBe(1);

    const nameConflict = encode(
      "---\nname: fresh-skill\ndescription: 冲突导入\n---",
    );
    caught = undefined;
    try {
      await service().importMarkdown({
        markdown: nameConflict,
        categoryCode: "coding",
        name: "existing name",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "name_conflict",
      message: "名称 existing name 已存在",
      details: { field: "name", value: "existing name" },
    });
    expect(await skillCount()).toBe(1);
    expect(await packageCount()).toBe(1);
    const afterConflict = await db.one<{
      name: string;
      slug: string;
      description: string;
      version: string;
      revision: number;
      package_key: string;
      package_digest: string;
    }>(
      `select name, slug, description, version, revision, package_key, package_digest
       from skill where id = $1`,
      [existing.id],
    );
    expect(afterConflict).toEqual(existingRow);

    const retried = await service().importMarkdown({
      markdown: nameConflict,
      categoryCode: "coding",
      name: "Fresh Skill",
    });
    expect(retried).toMatchObject({
      revision: 1,
      name: "Fresh Skill",
      slug: "fresh-skill",
    });
    expect(await skillCount()).toBe(2);
    expect(await packageCount()).toBe(2);
  });
});
