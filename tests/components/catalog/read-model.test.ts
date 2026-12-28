import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { NotFoundError, normalizePageQuery } from "../../../src/core/kernel/index.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createTestContext, type TestContext } from "../../helpers/app.ts";

let ctx: TestContext;

const MISSING_ID = "0191f2f0-0000-7000-8000-000000000000";

function sections(content = "") {
  return {
    overview: `${content}概览`,
    steps: `${content}步骤`,
    examples: `${content}示例`,
    scripts: `${content}脚本`,
    verification: `${content}验证`,
  };
}

async function createHarness(name = "catalog-harness") {
  return ctx.harnessService.create({
    name,
    kind: "container",
    address: "10.0.4.11:7801",
    accessMode: "container_registry",
    concurrencyMax: 10,
    queuePolicy: "fifo",
  });
}

async function createTool(harnessId: string, name = "catalog-tool") {
  return ctx.toolService.create({
    name,
    kind: "cli",
    invocation: `${name} {input}`,
    harnessId,
    timeoutMs: 30000,
    params: [{ paramKey: "input", type: "string", description: "输入" }],
  });
}

async function createSkill(name = "catalog-skill", categoryCode = "coding") {
  const draft = await ctx.skillDraftService.createDraft(null);
  return ctx.skillDraftService.saveDraft(draft.id, null, {
    name,
    categoryCode,
    description: `${name} 描述`,
    tags: ["标签"],
    body: `## 概览\n`,
  });
}

async function createExpert(name = "catalog-expert") {
  return ctx.expertService.create({
    name,
    color: "#2563eb",
    role: "目录专家",
    persona: ["全局观"],
  });
}

function graphForExpert(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "阶段" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [{ id: "e1", from: "n1", to: "n2", kind: "seq" }],
  };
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

describe("catalog 只读组合", () => {
  test("Harness 投影组合工具计数，空集合返回数组", async () => {
    const harness = await createHarness();
    const empty = await ctx.catalog.listHarnesses({ page: normalizePageQuery() });
    expect(empty.total).toBe(1);
    expect(empty.items[0]).toMatchObject({ name: "catalog-harness", toolCount: 0, tags: [] });

    await createTool(harness.id, "tool-a");
    await createTool(harness.id, "tool-b");
    const withTools = await ctx.catalog.listHarnesses({ page: normalizePageQuery() });
    expect(withTools.items[0]?.toolCount).toBe(2);

    const detail = await ctx.catalog.getHarness(harness.id);
    expect(detail).toMatchObject({
      name: "catalog-harness",
      toolCount: 2,
      description: "",
      tags: [],
    });
  });

  test("工具投影补 harnessName/paramCount/usedByCount，详情保留参数顺序", async () => {
    const harness = await createHarness();
    const tool = await createTool(harness.id);

    const list = await ctx.catalog.listTools({ page: normalizePageQuery() });
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({
      name: "catalog-tool",
      harnessName: "catalog-harness",
      description: "",
      paramCount: 1,
      usedByCount: 0,
      status: "unverified",
      lastDebugAt: null,
    });
    expect("params" in (list.items[0] as object)).toBe(false);

    const detail = await ctx.catalog.getTool(tool.id);
    expect(detail.description).toBe("");
    expect(detail.params).toEqual([{ key: "input", type: "string", description: "输入" }]);
    expect(detail.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test("Skill 投影补 categoryLabel/usedByCount，详情保留五章与引用", async () => {
    const skill = await createSkill("skill-a", "coding");
    const expert = await createExpert();
    await ctx.expertService.setSkills(expert.id, 1, [skill.id]);

    const list = await ctx.catalog.listSkills({ page: normalizePageQuery() });
    expect(list.items[0]).toMatchObject({
      name: "skill-a",
      categoryCode: "coding",
      categoryLabel: "编码",
      version: "v1.0",
      description: "skill-a 描述",
      usedByCount: 1,
    });

    const detail = await ctx.catalog.getSkill(skill.id);
    expect(detail.files[0]!.path).toBe("SKILL.md");
    expect(detail.files[0]!.readOnly).toBe(true);
    expect(detail).toMatchObject({
      categoryLabel: "编码",
      usedByCount: 1,
      description: "skill-a 描述",
      body: "## 概览\n",
    });
  });

  test("Skill 列表批量计算多个 Skill 的 usedByCount", async () => {
    const alpha = await createSkill("skill-alpha", "coding");
    const beta = await createSkill("skill-beta", "docs");
    const unused = await createSkill("skill-unused", "testing");
    const first = await createExpert("expert-one");
    const second = await createExpert("expert-two");
    await ctx.expertService.setSkills(first.id, 1, [alpha.id, beta.id]);
    await ctx.expertService.setSkills(second.id, 1, [alpha.id]);

    const list = await ctx.catalog.listSkills({
      page: normalizePageQuery(),
      sort: "name",
    });
    expect(list.items.map((item) => [item.name, item.usedByCount])).toEqual([
      ["skill-alpha", 2],
      ["skill-beta", 1],
      ["skill-unused", 0],
    ]);
    expect(list.total).toBe(3);
  });

  test("专家投影组合 Skill 摘要与计数", async () => {
    const skill = await createSkill("skill-a", "retrieval");
    const expert = await createExpert("expert-a");
    await ctx.expertService.setSkills(expert.id, 1, [skill.id]);

    const list = await ctx.catalog.listExperts({
      page: normalizePageQuery(),
      sort: "name",
    });
    expect(list.items[0]).toMatchObject({
      name: "expert-a",
      persona: ["全局观"],
      skillCount: 1,
      refCount: 0,
      skills: [{ id: skill.id, name: "skill-a" }],
    });

    const detail = await ctx.catalog.getExpert(expert.id);
    expect(detail.skills).toEqual([
      {
        id: skill.id,
        name: "skill-a",
        categoryCode: "retrieval",
        categoryLabel: "检索",
        description: "skill-a 描述",
      },
    ]);
    expect(detail.refCount).toBe(0);
  });

  test("专家列表预览批量取前 3 个且保持装配顺序", async () => {
    const skills = [];
    for (const name of ["preview-a", "preview-b", "preview-c", "preview-d"]) {
      skills.push(await createSkill(name, "coding"));
    }
    const withFour = await createExpert("expert-b");
    const withTwo = await createExpert("expert-a");
    await ctx.expertService.setSkills(withFour.id, 1, [
      skills[0]!.id,
      skills[1]!.id,
      skills[2]!.id,
      skills[3]!.id,
    ]);
    await ctx.expertService.setSkills(withTwo.id, 1, [skills[3]!.id, skills[1]!.id]);

    const list = await ctx.catalog.listExperts({
      page: normalizePageQuery(),
      sort: "name",
    });
    expect(list.items.map((item) => item.name)).toEqual(["expert-a", "expert-b"]);
    expect(list.items[0]!.skills).toEqual([
      { id: skills[3]!.id, name: "preview-d" },
      { id: skills[1]!.id, name: "preview-b" },
    ]);
    expect(list.items[1]!.skills).toEqual([
      { id: skills[0]!.id, name: "preview-a" },
      { id: skills[1]!.id, name: "preview-b" },
      { id: skills[2]!.id, name: "preview-c" },
    ]);
  });

  test("专家列表按工作流过滤：单个、并集、未绑定专家与空集", async () => {
    const alpha = await createExpert("expert-a");
    const beta = await createExpert("expert-b");
    await createExpert("expert-c");
    const workflowA = await ctx.workflowService.create({
      name: "流程 A",
      type: "研发",
      graph: graphForExpert(alpha.id),
    });
    const workflowB = await ctx.workflowService.create({
      name: "流程 B",
      type: "研发",
      graph: graphForExpert(beta.id),
    });

    const single = await ctx.catalog.listExperts({
      page: normalizePageQuery(),
      workflowIds: [workflowA.id],
    });
    expect(single.items.map((expert) => expert.name)).toEqual(["expert-a"]);
    expect(single.total).toBe(1);

    const union = await ctx.catalog.listExperts({
      page: normalizePageQuery(),
      workflowIds: [workflowA.id, workflowB.id, workflowA.id],
      sort: "name",
    });
    expect(union.items.map((expert) => expert.name)).toEqual(["expert-a", "expert-b"]);
    expect(union.total).toBe(2);

    const all = await ctx.catalog.listExperts({ page: normalizePageQuery() });
    expect(all.total).toBe(3);

    const empty = await ctx.catalog.listExperts({
      page: normalizePageQuery(),
      workflowIds: [MISSING_ID],
    });
    expect(empty).toEqual({ items: [], total: 0, limit: 50, offset: 0 });

    const narrowed = await ctx.catalog.listExperts({
      page: normalizePageQuery(),
      workflowIds: [workflowA.id],
      q: "expert-b",
    });
    expect(narrowed).toEqual({ items: [], total: 0, limit: 50, offset: 0 });
  });

  test("工作流列表/详情经读模型透传节点 resetContextOnReentry", async () => {
    const expert = await createExpert();
    const graph = graphForExpert(expert.id);
    graph.nodes[0] = { ...graph.nodes[0]!, resetContextOnReentry: true };
    const created = await ctx.workflowService.create({
      name: "目录流程",
      type: "研发",
      graph,
    });

    const detail = await ctx.catalog.getWorkflow(created.id);
    expect(detail.graph.nodes.map((node) => node.resetContextOnReentry)).toEqual([true, false]);
    const page = await ctx.catalog.listWorkflows({ page: normalizePageQuery() });
    expect(page.items[0]).toMatchObject({ id: created.id, name: "目录流程" });
  });

  test("引用投影对三类资产返回同源摘要，无引用返回空数组", async () => {
    const harness = await createHarness();
    const tool = await createTool(harness.id);
    const skill = await createSkill();
    const expert = await createExpert();
    await ctx.expertService.setSkills(expert.id, 1, [skill.id]);

    const harnessRefs = await ctx.catalog.referencesForHarness(harness.id);
    expect(harnessRefs).toEqual({
      asset: { type: "harness", id: harness.id, name: "catalog-harness" },
      total: 1,
      items: [{ type: "tool", id: tool.id, name: "catalog-tool" }],
    });

    // 专家工具装配已下线，工具不再有专家引用。
    const toolRefs = await ctx.catalog.referencesForTool(tool.id);
    expect(toolRefs).toEqual({
      asset: { type: "tool", id: tool.id, name: "catalog-tool" },
      total: 0,
      items: [],
    });

    const skillRefs = await ctx.catalog.referencesForSkill(skill.id);
    expect(skillRefs).toEqual({
      asset: { type: "skill", id: skill.id, name: "catalog-skill" },
      total: 1,
      items: [{ type: "expert", id: expert.id, name: "catalog-expert" }],
    });

    await expect(ctx.catalog.referencesForTool(MISSING_ID)).rejects.toBeInstanceOf(NotFoundError);
    await expect(ctx.catalog.referencesForHarness(MISSING_ID)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(ctx.catalog.referencesForSkill(MISSING_ID)).rejects.toBeInstanceOf(
      NotFoundError,
    );

    const emptyHarness = await createHarness("empty-harness");
    expect(await ctx.catalog.check("harness", emptyHarness.id)).toEqual([]);
    expect(await ctx.catalog.check("tool", tool.id)).toEqual([]);
    expect(await ctx.catalog.check("skill", skill.id)).toEqual([
      { type: "expert", id: expert.id, name: "catalog-expert" },
    ]);
  });

  test("listToolsByHarness 与 listExpertsUsingSkill 只返回引用摘要", async () => {
    const harness = await createHarness();
    const tool = await createTool(harness.id, "z-tool");
    const expert = await createExpert();

    expect(await ctx.catalog.listToolsByHarness(harness.id)).toEqual([
      { type: "tool", id: tool.id, name: "z-tool" },
    ]);

    const skill = await createSkill();
    await ctx.expertService.setSkills(expert.id, 1, [skill.id]);
    expect(await ctx.catalog.listExpertsUsingSkill(skill.id)).toEqual([
      { type: "expert", id: expert.id, name: "catalog-expert" },
    ]);
    expect(await ctx.catalog.listToolsByHarness(MISSING_ID)).toEqual([]);
  });
});
