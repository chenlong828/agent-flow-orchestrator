import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, withRevision, type TestContext } from "../../helpers/app.ts";
import {
  buildSkillPackage,
  parseSkillMarkdown,
  readSkillPackage,
} from "../../../src/components/skill/package.ts";

let ctx: TestContext;

type DraftBody = {
  id: string;
  skillId: string | null;
  baseRevision: number | null;
  baseVersion: string | null;
  expiresAt: string;
  createdAt: string;
  files: { path: string; size: number; readOnly: boolean }[];
};

function basePath(): string {
  return "http://127.0.0.1:3000";
}

async function createDraft(skillId?: string): Promise<DraftBody> {
  const response = await call(ctx.app, "POST", "/api/v1/skill-drafts", {
    body: skillId === undefined ? {} : { skillId },
  });
  expect(response.status).toBe(201);
  return response.body as DraftBody;
}

async function upload(draftId: string, path: string, content: string): Promise<Response> {
  const form = new FormData();
  form.set("path", path);
  form.set("file", new File([content], "file.txt", { type: "text/plain" }));
  return ctx.app(
    new Request(`${basePath()}/api/v1/skill-drafts/${draftId}/files`, {
      method: "POST",
      body: form,
    }),
  );
}

function saveBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "CRES 技能",
    categoryCode: "coding",
    description: "基于 Call Trace 定位符号引用链",
    tags: ["规范"],
    body: "## 适用场景\n\n内容\n",
    ...overrides,
  };
}

async function saveDraft(
  draftId: string,
  overrides: Record<string, unknown> = {},
  revision?: number,
) {
  return call(ctx.app, "POST", `/api/v1/skill-drafts/${draftId}/save`, {
    body: saveBody(overrides),
    headers: revision === undefined ? undefined : withRevision(revision),
  });
}

async function createSkill(
  name = "CRES 技能",
  categoryCode = "coding",
  tags: string[] = ["规范"],
): Promise<{ id: string; revision: number; version: string }> {
  const draft = await createDraft();
  const response = await saveDraft(draft.id, { name, categoryCode, tags });
  expect(response.status).toBe(201);
  return response.body as { id: string; revision: number; version: string };
}

async function downloadSkill(id: string, headers: Record<string, string> = {}) {
  return ctx.app(
    new Request(`${basePath()}/api/v1/skills/${id}/download`, { headers }),
  );
}

type SkillImportOptions = {
  markdown?: string | Uint8Array;
  fileName?: string;
  categoryCode?: string | null;
  tags?: string[];
  name?: string;
  slug?: string;
  description?: string;
  omitFile?: boolean;
  secondFile?: boolean;
  unknownFields?: Record<string, string>;
};

const encoder = new TextEncoder();

function toBlobPart(value: string | Uint8Array): BlobPart {
  if (typeof value === "string") return value;
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer as ArrayBuffer;
}

function importForm(options: SkillImportOptions = {}): FormData {
  const form = new FormData();
  if (!options.omitFile) {
    const markdown = options.markdown ?? [
      "---",
      "name: imported-skill",
      "description: 从外部单文件导入的技能",
      "---",
      "## 适用场景",
      "",
      "从单文件导入。",
    ].join("\n");
    form.set(
      "file",
      new File([toBlobPart(markdown)], options.fileName ?? "SKILL.md", {
        type: "text/markdown",
      }),
    );
    if (options.secondFile) {
      form.append(
        "file",
        new File(["second"], "second-SKILL.md", { type: "text/markdown" }),
      );
    }
  }
  if (options.categoryCode !== null) {
    form.set("categoryCode", options.categoryCode ?? "coding");
  }
  for (const tag of options.tags ?? []) form.append("tags", tag);
  if (options.name !== undefined) form.set("name", options.name);
  if (options.slug !== undefined) form.set("slug", options.slug);
  if (options.description !== undefined) form.set("description", options.description);
  for (const [key, value] of Object.entries(options.unknownFields ?? {})) {
    form.set(key, value);
  }
  return form;
}

async function postSkillImport(
  options: SkillImportOptions = {},
  headers: Record<string, string> = {},
) {
  return ctx.app(
    new Request(`${basePath()}/api/v1/skills/import`, {
      method: "POST",
      headers: new Headers(headers),
      body: importForm(options),
    }),
  );
}

async function importResponse(
  options: SkillImportOptions = {},
  headers: Record<string, string> = {},
) {
  const response = await postSkillImport(options, headers);
  const text = await response.text();
  return {
    status: response.status,
    body: text === "" ? null : (JSON.parse(text) as any),
    headers: response.headers,
  };
}

function expectHttpError(
  response: { status: number; body: any },
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  expect(response.status).toBe(status);
  expect(response.body.error.code).toBe(code);
  expect(response.body.error.message).toBe(message);
  if (details === undefined) {
    expect(response.body.error.details).toBeUndefined();
  } else {
    expect(response.body.error.details).toEqual(details);
  }
}

async function readDocument(id: string): Promise<{ text: string; etag: string | null }> {
  const response = await ctx.app(
    new Request(`${basePath()}/api/v1/skills/${id}/document`),
  );
  expect(response.status).toBe(200);
  return { text: await response.text(), etag: response.headers.get("etag") };
}

async function readDownloadedPackage(id: string) {
  const response = await downloadSkill(id);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");
  const entries = readSkillPackage(new Uint8Array(await response.arrayBuffer()));
  return { response, entries };
}

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetBusinessData();
});

afterAll(async () => {
  await closeTestDb();
});

describe("SCN-0002 Skill 草稿与发布", () => {
  test("TC-SKL-001 新建草稿上传附件后保存生成 v1.0 包，草稿被消费", async () => {
    const draft = await createDraft();
    expect(draft).toMatchObject({
      skillId: null,
      baseRevision: null,
      baseVersion: null,
      files: [],
    });
    expect(new Date(draft.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const uploaded = await upload(draft.id, "scripts/run.sh", "echo hi");
    expect(uploaded.status).toBe(200);
    const uploadedBody = (await uploaded.json()) as {
      files: { path: string; size: number; readOnly: boolean }[];
    };
    expect(uploadedBody.files.map((file) => file.path)).toEqual(["scripts/run.sh"]);
    expect(uploadedBody.files[0]).toMatchObject({
      path: "scripts/run.sh",
      size: 7,
      readOnly: false,
    });
    expect((await upload(draft.id, "references/usage.md", "# 用法\n")).status).toBe(200);

    const saved = await saveDraft(draft.id, {
      name: "场景发布技能",
      tags: ["发布", "发布"],
      body: "## 适用场景\n\n场景正文\n",
    });
    expect(saved.status).toBe(201);
    expect(saved.headers.get("location")).toBe(`/api/v1/skills/${saved.body.id}`);
    expect(saved.body).toMatchObject({ revision: 1, version: "v1.0" });
    expect(Object.hasOwn(saved.body, "created")).toBe(false);
    expect((await call(ctx.app, "GET", `/api/v1/skill-drafts/${draft.id}`)).status).toBe(404);

    const detail = await call(ctx.app, "GET", `/api/v1/skills/${saved.body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      name: "场景发布技能",
      categoryCode: "coding",
      categoryLabel: "编码",
      version: "v1.0",
      enabled: true,
      revision: 1,
      usedByCount: 0,
    });
    expect(detail.body.tags).toEqual(["发布"]);
    expect(detail.body.body).toBe("## 适用场景\n\n场景正文\n");
    expect(detail.body.files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "references/usage.md",
      "scripts/run.sh",
    ]);
    expect(detail.body.files.every((file: { readOnly: boolean }) => file.readOnly)).toBe(true);

    const list = await call(
      ctx.app,
      "GET",
      "/api/v1/skills?q=场景发布&category=coding&tag=发布",
    );
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].name).toBe("场景发布技能");
  });

  test("TC-SKL-002 已有 Skill 草稿复制整包，保存递增 minor 并更新文档与下载", async () => {
    const created = await createSkill("场景迭代技能");
    const draft = await createDraft(created.id);
    expect(draft).toMatchObject({
      skillId: created.id,
      baseRevision: 1,
      baseVersion: "v1.0",
    });
    expect(draft.files.map((file) => file.path)).toEqual(["SKILL.md"]);
    expect(draft.files[0]).toMatchObject({ path: "SKILL.md", readOnly: true });

    expect((await upload(draft.id, "scripts/old.sh", "old")).status).toBe(200);
    const renamed = await call(ctx.app, "PATCH", `/api/v1/skill-drafts/${draft.id}/files`, {
      body: { path: "scripts/old.sh", newPath: "references/new.sh" },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "references/new.sh",
    ]);

    const saved = await saveDraft(
      draft.id,
      { name: "场景迭代技能", body: "## 适用场景\n\n第二版正文\n" },
      1,
    );
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ id: created.id, revision: 2, version: "v1.1" });

    const detail = await call(ctx.app, "GET", `/api/v1/skills/${created.id}`);
    expect(detail.body.body).toBe("## 适用场景\n\n第二版正文\n");
    expect(detail.body.files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "references/new.sh",
    ]);

    const document = await ctx.app(
      new Request(`${basePath()}/api/v1/skills/${created.id}/document`),
    );
    expect(document.status).toBe(200);
    expect(document.headers.get("etag")).toBe('"2"');
    const markdown = await document.text();
    expect(parseSkillMarkdown(markdown)).toMatchObject({
      name: detail.body.slug,
      version: "v1.1",
      body: "## 适用场景\n\n第二版正文\n",
    });

    const download = await downloadSkill(created.id);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain(
      `${detail.body.slug}-v1.1.zip`,
    );
    const entries = readSkillPackage(new Uint8Array(await download.arrayBuffer()));
    expect(entries.map((entry) => entry.path)).toEqual(["SKILL.md", "references/new.sh"]);
    expect(new TextDecoder().decode(entries[1]!.data)).toBe("old");
  });

  test("TC-SKL-003 保存失败保留草稿与旧 Skill，改名后可重试成功", async () => {
    const existing = await createSkill("已存在技能");
    const draft = await createDraft();
    expect((await upload(draft.id, "scripts/keep.sh", "keep")).status).toBe(200);

    const conflict = await saveDraft(draft.id, { name: "已存在技能" });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("name_conflict");

    const keptDraft = await call(ctx.app, "GET", `/api/v1/skill-drafts/${draft.id}`);
    expect(keptDraft.status).toBe(200);
    expect(keptDraft.body.files.map((file: { path: string }) => file.path)).toEqual([
      "scripts/keep.sh",
    ]);
    const unchanged = await call(ctx.app, "GET", `/api/v1/skills/${existing.id}`);
    expect(unchanged.body).toMatchObject({
      name: "已存在技能",
      revision: 1,
      version: "v1.0",
    });

    const saved = await saveDraft(draft.id, { name: "改名后技能" });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ revision: 1, version: "v1.0" });
    const detail = await call(ctx.app, "GET", `/api/v1/skills/${saved.body.id}`);
    expect(detail.body.files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "scripts/keep.sh",
    ]);
  });

  test("TC-SKL-004 更新保存缺 If-Match 返回 428、旧版本 409，失败保留草稿", async () => {
    const created = await createSkill("并发技能");
    const draft = await createDraft(created.id);
    expect((await upload(draft.id, "references/a.md", "a")).status).toBe(200);

    const missing = await saveDraft(draft.id, { name: "并发技能 v2" });
    expect(missing.status).toBe(428);
    expect(missing.body.error.code).toBe("precondition_required");

    const stale = await saveDraft(draft.id, { name: "并发技能 v2" }, 99);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("revision_conflict");
    expect(stale.body.error.details.currentRevision).toBe(1);

    const fresh = await createDraft();
    const wrong = await saveDraft(fresh.id, { name: "新建带 If-Match" }, 1);
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe("validation_error");

    const afterFailure = await call(ctx.app, "GET", `/api/v1/skills/${created.id}`);
    expect(afterFailure.body).toMatchObject({ revision: 1, version: "v1.0" });
    const keptDraft = await call(ctx.app, "GET", `/api/v1/skill-drafts/${draft.id}`);
    expect(keptDraft.status).toBe(200);
    expect(keptDraft.body.files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "references/a.md",
    ]);

    const saved = await saveDraft(draft.id, { name: "并发技能 v2" }, 1);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ revision: 2, version: "v1.1" });
  });
});

describe("SCN-0003 Skill 检索与供给", () => {
  test("TC-SKR-001 列表按检索、分类、标签与启停过滤，并返回分类与引用计数", async () => {
    const first = await createSkill("检索技能 A", "coding", ["检索"]);
    const second = await createSkill("检索技能 B", "review", ["审视"]);
    const expert = await call(ctx.app, "POST", "/api/v1/experts", {
      body: {
        name: "检索专家",
        color: "#123456",
        role: "检索 Skill",
        skillIds: [first.id],
      },
    });
    expect(expert.status).toBe(201);

    const byCategory = await call(ctx.app, "GET", "/api/v1/skills?category=coding");
    expect(byCategory.body.total).toBe(1);
    expect(byCategory.body.items[0]).toMatchObject({
      id: first.id,
      name: "检索技能 A",
      categoryLabel: "编码",
      usedByCount: 1,
      tags: ["检索"],
    });

    const byTag = await call(ctx.app, "GET", "/api/v1/skills?tag=审视");
    expect(byTag.body.items.map((item: { id: string }) => item.id)).toEqual([second.id]);

    const searched = await call(
      ctx.app,
      "GET",
      "/api/v1/skills?q=检索技能&sort=name:asc",
    );
    expect(searched.body.items.map((item: { name: string }) => item.name)).toEqual([
      "检索技能 A",
      "检索技能 B",
    ]);

    const disabledOnly = await call(ctx.app, "GET", "/api/v1/skills?enabled=false");
    expect(disabledOnly.body.total).toBe(0);

    const categories = await call(ctx.app, "GET", "/api/v1/skill-categories");
    expect(categories.body.items.map((item: { code: string }) => item.code)).toEqual([
      "coding",
      "retrieval",
      "review",
      "testing",
      "process",
      "docs",
    ]);
  });

  test("TC-SKR-002 详情返回正文与文件清单，文档原文可按 ETag 条件读取", async () => {
    const created = await createSkill("场景文档技能");
    const draft = await createDraft(created.id);
    expect((await upload(draft.id, "references/usage.md", "# 用法\n")).status).toBe(200);
    const saved = await saveDraft(
      draft.id,
      { name: "场景文档技能", body: "## 适用场景\n\n文档正文\n" },
      1,
    );
    expect(saved.status).toBe(200);

    const detail = await call(ctx.app, "GET", `/api/v1/skills/${created.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.body).toBe("## 适用场景\n\n文档正文\n");
    expect(detail.body.files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "references/usage.md",
    ]);
    expect(detail.body.files.every((file: { readOnly: boolean }) => file.readOnly)).toBe(true);

    const document = await ctx.app(
      new Request(`${basePath()}/api/v1/skills/${created.id}/document`),
    );
    expect(document.status).toBe(200);
    expect(document.headers.get("content-type")).toContain("text/markdown");
    expect(document.headers.get("etag")).toBe('"2"');
    const markdown = await document.text();
    expect(markdown.endsWith("\n")).toBe(true);
    const skill = await call(ctx.app, "GET", `/api/v1/skills/${created.id}`);
    expect(parseSkillMarkdown(markdown)).toMatchObject({
      name: skill.body.slug,
      description: "基于 Call Trace 定位符号引用链",
      version: "v1.1",
      body: "## 适用场景\n\n文档正文\n",
    });

    const notModified = await ctx.app(
      new Request(`${basePath()}/api/v1/skills/${created.id}/document`, {
        headers: { "if-none-match": '"2"' },
      }),
    );
    expect(notModified.status).toBe(304);
  });

  test("TC-SKR-003 下载 zip 含当前包内容且支持 304，停用后仍可读", async () => {
    const created = await createSkill("场景下载技能");
    const draft = await createDraft(created.id);
    expect((await upload(draft.id, "scripts/run.sh", "echo hi")).status).toBe(200);
    expect(
      (
        await saveDraft(
          draft.id,
          { name: "场景下载技能", body: "## 适用场景\n\n下载正文\n" },
          1,
        )
      ).status,
    ).toBe(200);

    const download = await downloadSkill(created.id);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/zip");
    const skill = await call(ctx.app, "GET", `/api/v1/skills/${created.id}`);
    const disposition = download.headers.get("content-disposition") ?? "";
    expect(disposition).toContain("attachment;");
    expect(disposition).toContain(`${skill.body.slug}-v1.1.zip`);
    expect(download.headers.get("etag")).toBe('"2"');
    const entries = readSkillPackage(new Uint8Array(await download.arrayBuffer()));
    expect(entries.map((entry) => entry.path)).toEqual(["SKILL.md", "scripts/run.sh"]);
    expect(new TextDecoder().decode(entries[1]!.data)).toBe("echo hi");

    const notModified = await downloadSkill(created.id, { "if-none-match": '"2"' });
    expect(notModified.status).toBe(304);
    expect((await notModified.arrayBuffer()).byteLength).toBe(0);

    const disabled = await call(ctx.app, "PATCH", `/api/v1/skills/${created.id}/enabled`, {
      body: { enabled: false },
      headers: withRevision(2),
    });
    expect(disabled.status).toBe(200);
    expect(disabled.body).toMatchObject({ enabled: false, revision: 3 });

    const detail = await call(ctx.app, "GET", `/api/v1/skills/${created.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.enabled).toBe(false);
    const document = await ctx.app(
      new Request(`${basePath()}/api/v1/skills/${created.id}/document`),
    );
    expect(document.status).toBe(200);
    expect(document.headers.get("etag")).toBe('"3"');
    expect((await downloadSkill(created.id)).status).toBe(200);
  });

  test("TC-SKR-004 未知 Skill 的详情、文档与下载返回 404，不返回 304", async () => {
    const missing = "0191f2f0-aaaa-7000-8000-000000000000";
    for (const path of [
      `/api/v1/skills/${missing}`,
      `/api/v1/skills/${missing}/document`,
      `/api/v1/skills/${missing}/download`,
    ]) {
      const response = await call(ctx.app, "GET", path, {
        headers: { "if-none-match": '"1"' },
      });
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("not_found");
    }

    const list = await call(ctx.app, "GET", "/api/v1/skills?q=不存在的技能");
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(0);
  });
});

describe("Skill 单文件 SKILL.md 导入", () => {
  test("TC-SKL-005 单文件 SKILL.md 导入：宽容解析新建并生成仅含 SKILL.md 的包与详情/下载", async () => {
    const markdown = [
      "---",
      "name: imported-skill",
      "description: 从外部单文件导入的技能",
      "---",
      "## 适用场景",
      "",
      "从单文件导入。",
    ].join("\n");
    const response = await importResponse(
      {
        markdown,
        fileName: "upload.bin",
        tags: ["规范", "导入", "规范"],
        unknownFields: { enabled: "false" },
      },
      { "x-actor": "importer" },
    );
    expect(response.status).toBe(201);
    expect(Object.keys(response.body).sort()).toEqual(
      ["id", "name", "revision", "slug", "updatedAt", "version"].sort(),
    );
    expect(response.body).toMatchObject({
      revision: 1,
      name: "imported-skill",
      slug: "imported-skill",
      version: "v1.0",
    });
    expect(response.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.body.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(response.headers.get("location")).toBe(
      `/api/v1/skills/${response.body.id}`,
    );

    const actor = await ctx.db.one<{ created_by: string; updated_by: string }>(
      "select created_by, updated_by from skill where id = $1",
      [response.body.id],
    );
    expect(actor).toEqual({ created_by: "importer", updated_by: "importer" });

    const detail = await call(ctx.app, "GET", `/api/v1/skills/${response.body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      id: response.body.id,
      name: "imported-skill",
      slug: "imported-skill",
      categoryCode: "coding",
      categoryLabel: "编码",
      description: "从外部单文件导入的技能",
      version: "v1.0",
      enabled: true,
      tags: ["规范", "导入"],
      usedByCount: 0,
      revision: 1,
      body: "## 适用场景\n\n从单文件导入。\n",
    });
    expect(detail.body.files).toEqual([
      { path: "SKILL.md", size: expect.any(Number), readOnly: true },
    ]);

    const document = await readDocument(response.body.id);
    expect(document.etag).toBe('"1"');
    expect(document.text).toBe(
      [
        "---",
        'name: "imported-skill"',
        'description: "从外部单文件导入的技能"',
        'version: "v1.0"',
        "---",
        "## 适用场景",
        "",
        "从单文件导入。",
        "",
      ].join("\n"),
    );
    expect(parseSkillMarkdown(document.text)).toEqual({
      name: "imported-skill",
      description: "从外部单文件导入的技能",
      version: "v1.0",
      body: "## 适用场景\n\n从单文件导入。\n",
    });

    const downloaded = await readDownloadedPackage(response.body.id);
    expect(downloaded.response.headers.get("content-disposition")).toContain(
      "imported-skill-v1.0.zip",
    );
    expect(downloaded.entries.map((entry) => entry.path)).toEqual(["SKILL.md"]);
    expect(new TextDecoder().decode(downloaded.entries[0]!.data)).toBe(
      document.text,
    );

    const draft = await createDraft(response.body.id);
    expect(draft).toMatchObject({
      skillId: response.body.id,
      baseRevision: 1,
      baseVersion: "v1.0",
    });
    expect(draft.files.map((file) => file.path)).toEqual(["SKILL.md"]);
    const saved = await saveDraft(
      draft.id,
      {
        name: "导入后编辑",
        description: "编辑后的描述",
        tags: ["编辑"],
        body: "## 编辑\n\n新正文\n",
      },
      1,
    );
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      id: response.body.id,
      revision: 2,
      version: "v1.1",
    });
    const edited = await call(ctx.app, "GET", `/api/v1/skills/${response.body.id}`);
    expect(edited.body).toMatchObject({
      name: "导入后编辑",
      slug: "imported-skill",
      description: "编辑后的描述",
      version: "v1.1",
      revision: 2,
      tags: ["编辑"],
      body: "## 编辑\n\n新正文\n",
    });
    const editedDocument = await readDocument(response.body.id);
    expect(editedDocument.etag).toBe('"2"');
    expect(parseSkillMarkdown(editedDocument.text)).toMatchObject({
      name: "imported-skill",
      description: "编辑后的描述",
      version: "v1.1",
      body: "## 编辑\n\n新正文\n",
    });
    const editedDownload = await readDownloadedPackage(response.body.id);
    expect(editedDownload.entries.map((entry) => entry.path)).toEqual(["SKILL.md"]);
    expect(editedDownload.response.headers.get("content-disposition")).toContain(
      "imported-skill-v1.1.zip",
    );
  });

  test("TC-SKL-006 导入覆盖字段、版本保留与缺省 v1.0、标签与分类校验", async () => {
    const versioned = await importResponse({
      markdown: [
        "---",
        'name: "fm-skill"',
        'description: "fm 描述"',
        'version: "v2.3"',
        "---",
        "## 正文",
        "内容",
      ].join("\n"),
      categoryCode: "review",
      tags: [" 规范 ", "导入", "规范"],
      name: "  覆盖展示名  ",
      slug: "override-skill",
      description: " 覆盖描述 ",
    });
    expect(versioned.status).toBe(201);
    expect(versioned.body).toMatchObject({
      revision: 1,
      name: "覆盖展示名",
      slug: "override-skill",
      version: "v2.3",
    });
    const versionedDetail = await call(
      ctx.app,
      "GET",
      `/api/v1/skills/${versioned.body.id}`,
    );
    expect(versionedDetail.body).toMatchObject({
      name: "覆盖展示名",
      slug: "override-skill",
      description: "覆盖描述",
      version: "v2.3",
      categoryCode: "review",
      categoryLabel: "审视",
      tags: ["规范", "导入"],
      body: "## 正文\n内容\n",
    });
    const versionedDocument = await readDocument(versioned.body.id);
    expect(versionedDocument.text).toBe(
      [
        "---",
        'name: "override-skill"',
        'description: "覆盖描述"',
        'version: "v2.3"',
        "---",
        "## 正文",
        "内容",
        "",
      ].join("\n"),
    );

    const fallback = await importResponse({
      markdown: [
        "---",
        "name: fallback-skill",
        "description: 回落描述",
        "---",
      ].join("\n"),
      categoryCode: "docs",
      name: "   ",
      slug: "   ",
      description: "   ",
    });
    expect(fallback.status).toBe(201);
    expect(fallback.body).toMatchObject({
      revision: 1,
      name: "fallback-skill",
      slug: "fallback-skill",
      version: "v1.0",
    });
    const fallbackDetail = await call(
      ctx.app,
      "GET",
      `/api/v1/skills/${fallback.body.id}`,
    );
    expect(fallbackDetail.body).toMatchObject({
      name: "fallback-skill",
      slug: "fallback-skill",
      description: "回落描述",
      version: "v1.0",
      categoryCode: "docs",
      categoryLabel: "文档",
      tags: [],
      body: "",
    });
    const fallbackDocument = await readDocument(fallback.body.id);
    expect(parseSkillMarkdown(fallbackDocument.text)).toMatchObject({
      name: "fallback-skill",
      description: "回落描述",
      version: "v1.0",
      body: "",
    });

    const valid = "---\nname: error-skill\ndescription: 错误映射\n---\n## 正文";
    const cases: [SkillImportOptions, number, string, string, unknown][] = [
      [
        { markdown: valid, categoryCode: null },
        400,
        "validation_error",
        "字段 categoryCode 不合法：长度必须在 1 到 50 之间",
        { field: "categoryCode", reason: "长度必须在 1 到 50 之间" },
      ],
      [
        { markdown: valid, categoryCode: "   " },
        400,
        "validation_error",
        "字段 categoryCode 不合法：长度必须在 1 到 50 之间",
        { field: "categoryCode", reason: "长度必须在 1 到 50 之间" },
      ],
      [
        { markdown: valid, categoryCode: "x".repeat(51) },
        400,
        "validation_error",
        "字段 categoryCode 不合法：长度必须在 1 到 50 之间",
        { field: "categoryCode", reason: "长度必须在 1 到 50 之间" },
      ],
      [
        { markdown: valid, categoryCode: "missing" },
        400,
        "validation_error",
        "字段 categoryCode 不合法：分类不存在",
        { field: "categoryCode", reason: "分类不存在" },
      ],
      [
        { markdown: valid, name: "x".repeat(81) },
        400,
        "validation_error",
        "字段 name 不合法：长度必须在 1 到 80 之间",
        { field: "name", reason: "长度必须在 1 到 80 之间" },
      ],
      [
        { markdown: valid, slug: "Bad_Slug" },
        400,
        "validation_error",
        "字段 slug 不合法：必须是 kebab-case（示例 workflow-init）",
        { field: "slug", reason: "必须是 kebab-case（示例 workflow-init）" },
      ],
      [
        { markdown: valid, description: "x".repeat(401) },
        400,
        "validation_error",
        "字段 description 不合法：长度必须在 1 到 400 之间",
        { field: "description", reason: "长度必须在 1 到 400 之间" },
      ],
      [
        { markdown: valid, tags: ["规范", "   "] },
        400,
        "validation_error",
        "字段 tags 不合法：标签不能为空",
        { field: "tags", reason: "标签不能为空" },
      ],
    ];
    for (const [options, status, code, message, details] of cases) {
      expectHttpError(await importResponse(options), status, code, message, details);
    }

    const nonStringForm = importForm({ markdown: valid });
    nonStringForm.set(
      "name",
      new File(["x"], "name.txt", { type: "text/plain" }),
    );
    const nonStringResponse = await ctx.app(
      new Request(`${basePath()}/api/v1/skills/import`, {
        method: "POST",
        body: nonStringForm,
      }),
    );
    expectHttpError(
      {
        status: nonStringResponse.status,
        body: await nonStringResponse.json(),
      },
      400,
      "validation_error",
      "字段 name 不合法：必须是字符串",
      { field: "name", reason: "必须是字符串" },
    );

    const list = await call(ctx.app, "GET", "/api/v1/skills");
    expect(list.body.total).toBe(2);
  });

  test("TC-SKL-007 导入名称/系统标识冲突 409 且不覆盖已有 Skill，失败清理无孤儿", async () => {
    const existing = await importResponse({
      markdown: "---\nname: existing-skill\ndescription: 已有描述\nversion: v1.0\n---\n原正文",
      categoryCode: "coding",
      name: "Existing Name",
    });
    expect(existing.status).toBe(201);
    const before = await call(ctx.app, "GET", `/api/v1/skills/${existing.body.id}`);
    expect(before.status).toBe(200);

    const slugConflict = await importResponse({
      markdown: "---\nname: existing-skill\ndescription: 冲突导入\n---\n新正文",
      categoryCode: "coding",
    });
    expectHttpError(
      slugConflict,
      409,
      "name_conflict",
      "系统标识 existing-skill 已存在",
      { field: "slug", value: "existing-skill" },
    );

    const nameConflict = await importResponse({
      markdown: "---\nname: fresh-skill\ndescription: 冲突导入\n---",
      categoryCode: "coding",
      name: "existing name",
    });
    expectHttpError(
      nameConflict,
      409,
      "name_conflict",
      "名称 existing name 已存在",
      { field: "name", value: "existing name" },
    );

    const afterConflicts = await call(
      ctx.app,
      "GET",
      `/api/v1/skills/${existing.body.id}`,
    );
    expect(afterConflicts.body).toEqual(before.body);
    const listAfterConflicts = await call(ctx.app, "GET", "/api/v1/skills");
    expect(listAfterConflicts.body.total).toBe(1);

    const retried = await importResponse({
      markdown: "---\nname: fresh-skill\ndescription: 重试导入\n---",
      categoryCode: "coding",
      name: "Fresh Skill",
      slug: "existing-skill-2",
    });
    expect(retried.status).toBe(201);
    expect(retried.body).toMatchObject({
      revision: 1,
      name: "Fresh Skill",
      slug: "existing-skill-2",
      version: "v1.0",
    });
    const listAfterRetry = await call(ctx.app, "GET", "/api/v1/skills");
    expect(listAfterRetry.body.total).toBe(2);
    const stillUnchanged = await call(
      ctx.app,
      "GET",
      `/api/v1/skills/${existing.body.id}`,
    );
    expect(stillUnchanged.body).toEqual(before.body);
  });

  test("TC-SKL-008 导入格式/编码/大小/分类错误映射与既有 zip 导入/草稿回归", async () => {
    const url = `${basePath()}/api/v1/skills/import`;
    const jsonResponse = await ctx.app(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    const jsonBody = await jsonResponse.json();
    expectHttpError(
      { status: jsonResponse.status, body: jsonBody },
      415,
      "unsupported_media_type",
      "请求内容类型必须是 multipart/form-data",
    );
    const noTypeResponse = await ctx.app(new Request(url, { method: "POST" }));
    expectHttpError(
      { status: noTypeResponse.status, body: await noTypeResponse.json() },
      415,
      "unsupported_media_type",
      "请求内容类型必须是 multipart/form-data",
    );
    const brokenMultipart = await ctx.app(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "multipart/form-data" },
        body: "not-multipart",
      }),
    );
    expectHttpError(
      { status: brokenMultipart.status, body: await brokenMultipart.json() },
      400,
      "validation_error",
      "字段 body 不合法：multipart 请求体不合法",
      { field: "body", reason: "multipart 请求体不合法" },
    );

    expectHttpError(
      await importResponse({ omitFile: true }),
      400,
      "validation_error",
      "字段 file 不合法：缺少 file 字段",
      { field: "file", reason: "缺少 file 字段" },
    );
    const stringFileForm = importForm({ omitFile: true });
    stringFileForm.set("file", "not-a-file");
    stringFileForm.set("categoryCode", "coding");
    const stringFileResponse = await ctx.app(
      new Request(url, { method: "POST", body: stringFileForm }),
    );
    expectHttpError(
      { status: stringFileResponse.status, body: await stringFileResponse.json() },
      400,
      "validation_error",
      "字段 file 不合法：缺少 file 字段",
      { field: "file", reason: "缺少 file 字段" },
    );
    expectHttpError(
      await importResponse({ secondFile: true }),
      400,
      "validation_error",
      "字段 file 不合法：只支持单个 file 字段",
      { field: "file", reason: "只支持单个 file 字段" },
    );
    expectHttpError(
      await importResponse({ markdown: "" }),
      400,
      "validation_error",
      "字段 file 不合法：文件不能为空",
      { field: "file", reason: "文件不能为空" },
    );

    const rawHeader = "---\nname: a\ndescription: b\n---\n";
    const expandedBody = "x".repeat(16384 - encoder.encode(rawHeader).byteLength);
    const rawAtLimit = rawHeader + expandedBody;
    const generatedPrefix = [
      "---",
      'name: "a"',
      'description: "b"',
      'version: "v1.0"',
      "---",
      "",
    ].join("\n");
    const generatedBytes =
      encoder.encode(generatedPrefix).byteLength + expandedBody.length + 1;
    const formatCases: [SkillImportOptions, number, string, string, unknown][] = [
      [
        { markdown: new Uint8Array([0xff, 0xfe]) },
        400,
        "validation_error",
        "字段 SKILL.md 不合法：必须是 UTF-8",
        { field: "SKILL.md", reason: "必须是 UTF-8" },
      ],
      [
        { markdown: "# 标题" },
        400,
        "validation_error",
        "字段 SKILL.md 不合法：缺少 frontmatter",
        { field: "SKILL.md", reason: "缺少 frontmatter" },
      ],
      [
        { markdown: "---\nname: a\ndescription: b\n" },
        400,
        "validation_error",
        "字段 SKILL.md 不合法：frontmatter 未闭合",
        { field: "SKILL.md", reason: "frontmatter 未闭合" },
      ],
      [
        { markdown: "---\nname: a\ndescription: b\nlicense: MIT\n---" },
        400,
        "validation_error",
        "字段 frontmatter 不合法：不允许的键：license",
        { field: "frontmatter", reason: "不允许的键：license" },
      ],
      [
        { markdown: "---\ndescription: b\n---" },
        400,
        "validation_error",
        "字段 frontmatter 不合法：缺少 name",
        { field: "frontmatter", reason: "缺少 name" },
      ],
      [
        { markdown: "---\nname: a\ndescription: b\nversion: 1.0\n---" },
        400,
        "validation_error",
        "字段 version 不合法：版本号不合法：1.0",
        { field: "version", reason: "版本号不合法：1.0" },
      ],
      [
        { markdown: "---\nname: Bad_Slug\ndescription: b\n---" },
        400,
        "validation_error",
        "字段 name 不合法：必须是 kebab-case（示例 workflow-init）",
        { field: "name", reason: "必须是 kebab-case（示例 workflow-init）" },
      ],
      [
        { markdown: "---\nname: a\ndescription:   \n---" },
        400,
        "validation_error",
        "字段 description 不合法：长度必须在 1 到 400 之间",
        { field: "description", reason: "长度必须在 1 到 400 之间" },
      ],
      [
        { markdown: "---\nname: a\ndescription: b\n---\n正文", categoryCode: "missing" },
        400,
        "validation_error",
        "字段 categoryCode 不合法：分类不存在",
        { field: "categoryCode", reason: "分类不存在" },
      ],
      [
        { markdown: new Uint8Array(16385) },
        422,
        "skill_md_too_large",
        "SKILL.md 超过 16384 字节",
        { limitBytes: 16384, actualBytes: 16385 },
      ],
      [
        { markdown: rawAtLimit },
        422,
        "skill_md_too_large",
        "SKILL.md 超过 16384 字节",
        { limitBytes: 16384, actualBytes: generatedBytes },
      ],
    ];
    for (const [options, status, code, message, details] of formatCases) {
      expectHttpError(await importResponse(options), status, code, message, details);
    }
    const emptyList = await call(ctx.app, "GET", "/api/v1/skills");
    expect(emptyList.body.total).toBe(0);

    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await call(ctx.app, method, "/api/v1/skills/import");
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("not_found");
    }
    const badId = await call(ctx.app, "GET", "/api/v1/skills/not-a-uuid");
    expectHttpError(
      badId,
      400,
      "validation_error",
      "字段 id 不合法：必须是 UUID",
      { field: "id", reason: "必须是 UUID" },
    );
    const missingId = await call(
      ctx.app,
      "GET",
      "/api/v1/skills/0191f2f0-0000-7000-8000-000000000000",
    );
    expect(missingId.status).toBe(404);
    expect(missingId.body.error.code).toBe("not_found");

    const zip = buildSkillPackage({
      name: "zip-skill",
      description: "zip 导入的技能",
      version: "v2.3",
      body: "## zip\n正文",
      files: [{ path: "scripts/run.sh", data: encoder.encode("echo hi") }],
    });
    const zipResult = await ctx.skillImportService.importPackage({
      package: zip,
      name: "ZIP 技能",
      categoryCode: "coding",
      tags: ["zip"],
      enabled: false,
    });
    expect(zipResult).toMatchObject({
      revision: 1,
      name: "ZIP 技能",
      slug: "zip-skill",
      version: "v2.3",
    });
    const zipDetail = await call(ctx.app, "GET", `/api/v1/skills/${zipResult.id}`);
    expect(zipDetail.body).toMatchObject({
      name: "ZIP 技能",
      slug: "zip-skill",
      version: "v2.3",
      enabled: false,
      tags: ["zip"],
      body: "## zip\n正文\n",
    });
    expect(zipDetail.body.files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "scripts/run.sh",
    ]);

    const draft = await createDraft();
    const saved = await saveDraft(draft.id, {
      name: "草稿回归",
      body: "## 草稿\n正文\n",
    });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ revision: 1, version: "v1.0" });
    const draftDetail = await call(ctx.app, "GET", `/api/v1/skills/${saved.body.id}`);
    expect(draftDetail.body).toMatchObject({
      name: "草稿回归",
      body: "## 草稿\n正文\n",
    });
  });
});
