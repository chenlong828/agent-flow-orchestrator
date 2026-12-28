import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unzipSync, zipSync } from "fflate";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, callRaw, createTestContext, type TestContext } from "../../helpers/app.ts";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetBusinessData();
});

afterAll(async () => {
  await closeTestDb();
});

async function makeSkill(name = "打包技能") {
  return ctx.skillService.create({
    name,
    categoryCode: "coding",
    description: "用于整体包测试",
    tags: ["打包"],
  });
}

async function makeExpert(name = "打包专家") {
  const skill = await makeSkill();
  return ctx.expertService.create({
    name,
    color: "#123456",
    role: "负责打包",
    skillIds: [skill.id],
  });
}

function graphFor(expertId: string) {
  return {
    stages: [{ id: "s1", name: "阶段" }],
    nodes: [
      {
        id: "n1",
        type: "start",
        name: "开始",
        stageId: "s1",
        expertId,
        resetContextOnReentry: true,
      },
      {
        id: "n2",
        type: "end",
        name: "结束",
        stageId: "s1",
        expertId,
        resetContextOnReentry: false,
      },
    ],
    edges: [{ id: "e1", from: "n1", to: "n2", kind: "seq" }],
  };
}

async function createWorkflow(name: string) {
  const expert = await makeExpert();
  const created = await call(ctx.app, "POST", "/api/v1/workflows", {
    body: { name, type: "研发", description: `${name} 说明`, graph: graphFor(expert.id) },
  });
  expect(created.status).toBe(201);
  return created.body as { id: string };
}

async function exportBundle(id: string): Promise<Uint8Array> {
  const response = await callRaw(ctx.app, "GET", `/api/v1/workflows/${id}/bundle`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");
  expect(response.headers.get("content-disposition")).toContain("attachment");
  return new Uint8Array(await response.arrayBuffer());
}

function manifestOf(data: Uint8Array): Record<string, any> {
  const entries = unzipSync(data);
  return JSON.parse(new TextDecoder().decode(entries["manifest.json"]));
}

async function importBundle(data: Uint8Array): Promise<Response> {
  const form = new FormData();
  form.append(
    "file",
    new File([data.buffer as ArrayBuffer], "workflow.zip", { type: "application/zip" }),
  );
  return ctx.app(
    new Request("http://127.0.0.1:3000/api/v1/workflows/import-bundle", {
      method: "POST",
      body: form,
    }),
  );
}

describe("SCN-0104 工作流整体迁移", () => {
  test("TC-WFB-001 导出 zip 含 manifest 与 Skill 原包", async () => {
    const workflow = await createWorkflow("HTTP 打包流程");
    const data = await exportBundle(workflow.id);
    const manifest = manifestOf(data);
    const entries = unzipSync(data);

    expect(manifest.bundleVersion).toBe(1);
    expect(manifest.workflow.name).toBe("HTTP 打包流程");
    expect(manifest.workflow.graph.nodes.some((node: any) => "expertId" in node)).toBe(false);
    expect(manifest.workflow.graph.nodes.some((node: any) => typeof node.expertKey === "string")).toBe(
      true,
    );
    expect(
      manifest.workflow.graph.nodes.map((node: any) => node.resetContextOnReentry),
    ).toEqual([true, false]);
    expect(manifest.skills).toHaveLength(1);
    expect(entries[manifest.skills[0].package]?.byteLength ?? 0).toBeGreaterThan(0);
    for (const skill of manifest.skills) {
      expect(skill.version).toBeUndefined();
      expect(skill.description).toBeUndefined();
    }
  });

  test("TC-WFB-002 导入空环境返回 201，工作流/专家/Skill 重建", async () => {
    const workflow = await createWorkflow("HTTP 导入流程");
    const data = await exportBundle(workflow.id);
    const manifest = manifestOf(data);
    await resetBusinessData();

    const response = await importBundle(data);
    expect(response.status).toBe(201);
    const body = (await response.json()) as any;
    expect(body.workflow.name).toBe("HTTP 导入流程");
    expect(body.workflow.graph.nodes.map((node: any) => node.id)).toEqual(["n1", "n2"]);
    expect(body.created.skills).toHaveLength(manifest.skills.length);
    expect(body.created.experts).toHaveLength(manifest.experts.length);
    expect(response.headers.get("location")).toBe(`/api/v1/workflows/${body.workflow.id}`);
    const importedDetail = await call(ctx.app, "GET", `/api/v1/workflows/${body.workflow.id}`);
    expect(
      importedDetail.body.graph.nodes.map(
        (node: { resetContextOnReentry: boolean }) => node.resetContextOnReentry,
      ),
    ).toEqual([true, false]);
  });

  test("TC-WFB-003 重复导入自动加后缀，已有资产不变", async () => {
    const workflow = await createWorkflow("HTTP 冲突流程");
    const data = await exportBundle(workflow.id);
    await resetBusinessData();

    const first = await importBundle(data);
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as any;
    const firstSkill = firstBody.created.skills[0] as { id: string; name: string; slug: string };

    const again = await importBundle(data);
    expect(again.status).toBe(201);
    const againBody = (await again.json()) as any;
    expect(againBody.workflow.name).toBe("HTTP 冲突流程 (2)");
    expect(againBody.created.skills[0].name).toBe(`${firstSkill.name} (2)`);
    expect(againBody.created.skills[0].slug).toBe(`${firstSkill.slug}-2`);

    const list = await call(ctx.app, "GET", "/api/v1/skills?limit=50");
    const rows = list.body.items as { id: string; name: string; slug: string }[];
    expect(rows.find((row) => row.id === firstSkill.id)).toMatchObject({
      name: firstSkill.name,
      slug: firstSkill.slug,
    });
  });

  test("TC-WFB-004 非法包与错误 Content-Type 被拒绝", async () => {
    const workflow = await createWorkflow("HTTP 非法流程");
    const data = await exportBundle(workflow.id);
    const entries = unzipSync(data);
    const manifest = manifestOf(data);
    manifest.extra = true;
    entries["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest));
    const tampered = zipSync(entries);

    const invalid = await importBundle(tampered);
    expect(invalid.status).toBe(400);
    expect((await invalid.json() as any).error.code).toBe("validation_error");

    const wrongType = await ctx.app(
      new Request("http://127.0.0.1:3000/api/v1/workflows/import-bundle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(wrongType.status).toBe(415);
    expect((await wrongType.json() as any).error.code).toBe("unsupported_media_type");
  });
});
