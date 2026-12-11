import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  NameConflictError,
  NotFoundError,
  RevisionConflictError,
  ValidationError,
  normalizePageQuery,
} from "../../../src/core/kernel/index.ts";
import {
  createExpertService,
  SkillNotFoundError,
} from "../../../src/components/expert/index.ts";
import { systemClock, uuidv7Ids } from "../../../src/core/platform/index.ts";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createTestContext, type TestContext } from "../../helpers/app.ts";

let ctx: TestContext;
let skillIds: string[];

function expertBody(name = "方案设计专家") {
  return {
    name,
    color: "#7c3aed",
    role: "在遗留方案基础上给出变更方案",
    persona: ["全局观", "谨慎"],
    duty: "输出技术方案与任务拆分",
  };
}

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetBusinessData();
  const skill1 = await ctx.skillService.create({
    name: "CRES 技能",
    categoryCode: "coding",
    description: "s",
    sections: { overview: "o", steps: "s", examples: "e", scripts: "sc", verification: "v" },
  });
  const skill2 = await ctx.skillService.create({
    name: "调用链分析",
    categoryCode: "retrieval",
    description: "s",
    sections: { overview: "o", steps: "s", examples: "e", scripts: "sc", verification: "v" },
  });
  skillIds = [skill1.id, skill2.id];
});

afterAll(async () => {
  await closeTestDb();
});

describe("专家写入规则", () => {
  test("创建后 revision=1，职责范围与人设按序回读，Skill 装配为空", async () => {
    const created = await ctx.expertService.create(expertBody());
    expect(created.revision).toBe(1);
    const detail = await ctx.catalog.getExpert(created.id);
    expect(detail).toMatchObject({
      name: "方案设计专家",
      color: "#7c3aed",
      enabled: true,
      persona: ["全局观", "谨慎"],
      duty: "输出技术方案与任务拆分",
      skillCount: 0,
      refCount: 0,
    });
    expect(detail.skills).toEqual([]);
  });

  test("名称唯一、颜色格式、角色非空被校验", async () => {
    await ctx.expertService.create(expertBody());
    const duplicate = await ctx.expertService
      .create(expertBody("方案设计专家"))
      .catch((e) => e);
    expect(duplicate.code).toBe("name_conflict");

    const badColor = await ctx.expertService
      .create({ ...expertBody("e1"), color: "red" })
      .catch((e) => e);
    expect(badColor).toBeInstanceOf(ValidationError);
    expect(badColor.details.field).toBe("color");

    const emptyRole = await ctx.expertService
      .create({ ...expertBody("e2"), role: "  " })
      .catch((e) => e);
    expect(emptyRole).toBeInstanceOf(ValidationError);
    expect(emptyRole.details.field).toBe("role");
  });

  test("更新拒绝改名冲突，原名称与 revision 不变", async () => {
    const first = await ctx.expertService.create(expertBody("expert-a"));
    await ctx.expertService.create({ ...expertBody("expert-b"), color: "#dc2626" });
    const conflict = await ctx.expertService
      .update(first.id, 1, { ...expertBody("expert-b"), color: "#dc2626" })
      .catch((e) => e);
    expect(conflict).toBeInstanceOf(NameConflictError);
    expect(conflict.code).toBe("name_conflict");

    const after = await ctx.catalog.getExpert(first.id);
    expect(after.name).toBe("expert-a");
    expect(after.revision).toBe(1);
  });

  test("启停拒绝非布尔值，未知资源 404，旧 revision 409", async () => {
    const badValue = await ctx.expertService
      .setEnabled("0191f2f0-0000-7000-8000-000000000000", 1, "false" as never)
      .catch((e) => e);
    expect(badValue).toBeInstanceOf(ValidationError);
    expect(badValue.details.field).toBe("enabled");

    const missing = await ctx.expertService
      .setEnabled("0191f2f0-0000-7000-8000-000000000000", 1, false)
      .catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundError);

    const created = await ctx.expertService.create(expertBody("toggle-expert"));
    await ctx.expertService.setEnabled(created.id, 1, false);
    const stale = await ctx.expertService.setEnabled(created.id, 1, true).catch((e) => e);
    expect(stale).toBeInstanceOf(RevisionConflictError);
    expect(stale.details.currentRevision).toBe(2);
  });

  test("删除未知资源 404，旧 revision 409", async () => {
    const missing = await ctx.expertService
      .delete("0191f2f0-0000-7000-8000-000000000000", 1)
      .catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundError);

    const created = await ctx.expertService.create(expertBody("delete-stale"));
    const stale = await ctx.expertService.delete(created.id, 2).catch((e) => e);
    expect(stale).toBeInstanceOf(RevisionConflictError);
    expect(stale.details.currentRevision).toBe(1);
  });

  test("更新整体替换人设并递增 revision，旧 revision 冲突", async () => {
    const created = await ctx.expertService.create(expertBody());
    const updated = await ctx.expertService.update(created.id, 1, {
      ...expertBody("方案设计专家 v2"),
      persona: ["独立"],
    });
    expect(updated.revision).toBe(2);
    const detail = await ctx.catalog.getExpert(created.id);
    expect(detail.name).toBe("方案设计专家 v2");
    expect(detail.persona).toEqual(["独立"]);

    const stale = await ctx.expertService.update(created.id, 1, expertBody()).catch((e) => e);
    expect(stale).toBeInstanceOf(RevisionConflictError);
    expect(stale.details.currentRevision).toBe(2);
  });

  test("Skill 装配整体替换并保持顺序，重复目标被拒绝", async () => {
    const created = await ctx.expertService.create(expertBody());
    const first = await ctx.expertService.setSkills(created.id, 1, skillIds);
    expect(first.revision).toBe(2);

    const detail = await ctx.catalog.getExpert(created.id);
    expect(detail.skills.map((skill) => skill.id)).toEqual(skillIds);
    expect(detail.skillCount).toBe(2);

    const duplicate = await ctx.expertService
      .setSkills(created.id, 2, [skillIds[0]!, skillIds[0]!])
      .catch((e) => e);
    expect(duplicate).toBeInstanceOf(ValidationError);
    expect(duplicate.details.field).toBe("items");
    expect((await ctx.catalog.getExpert(created.id)).revision).toBe(2);
  });

  test("同一专家内技能系统标识重复时入口拒绝，装配与 revision 不变", async () => {
    const stub = createExpertService({
      db: ctx.db,
      clock: systemClock,
      ids: uuidv7Ids,
      actor: "tester",
      guard: ctx.catalog,
      skillSlugs: {
        async slugsFor(ids) {
          return Object.fromEntries(ids.map((id) => [id, "duplicate-slug"]));
        },
      },
    });
    const created = await ctx.expertService.create(expertBody("slug 断言专家"));

    const createError = await stub
      .create({ ...expertBody("重复装配创建"), skillIds })
      .catch((error) => error);
    expect(createError).toBeInstanceOf(ValidationError);
    expect(createError.details.field).toBe("skillIds");
    expect(createError.message).toContain("duplicate-slug");
    const list = await ctx.catalog.listExperts({
      q: "重复装配创建",
      page: normalizePageQuery(),
    });
    expect(list.total).toBe(0);

    const setError = await stub.setSkills(created.id, 1, skillIds).catch((error) => error);
    expect(setError).toBeInstanceOf(ValidationError);
    expect(setError.details.field).toBe("items");
    expect(setError.message).toContain("duplicate-slug");

    const patchError = await stub
      .updateAggregate(created.id, 1, { skillIds })
      .catch((error) => error);
    expect(patchError).toBeInstanceOf(ValidationError);
    expect(patchError.details.field).toBe("skillIds");

    const detail = await ctx.catalog.getExpert(created.id);
    expect(detail.skillCount).toBe(0);
    expect(detail.revision).toBe(1);
  });

  test("目标不存在整批回滚，不留下半套装配且 revision 不变", async () => {
    const created = await ctx.expertService.create(expertBody());
    const missing = "0191f2f0-0000-7000-8000-000000000000";
    const error = await ctx.expertService
      .setSkills(created.id, 1, [skillIds[0]!, missing])
      .catch((e) => e);
    expect(error).toBeInstanceOf(SkillNotFoundError);
    expect(error.details.field).toBe("items");

    const after = await ctx.catalog.getExpert(created.id);
    expect(after.skillCount).toBe(0);
    expect(after.revision).toBe(1);
  });

  test("创建可带有序装配，revision=1 且一次回读完整", async () => {
    const created = await ctx.expertService.create({
      ...expertBody("带装配专家"),
      skillIds: [...skillIds].reverse(),
    });
    expect(created.revision).toBe(1);
    const detail = await ctx.catalog.getExpert(created.id);
    expect(detail.skills.map((skill) => skill.id)).toEqual([...skillIds].reverse());
    expect(detail.skillCount).toBe(2);
  });

  test("创建装配目标不存在时整批回滚，专家根也不留下", async () => {
    const missing = "0191f2f0-0000-7000-8000-000000000000";
    const error = await ctx.expertService
      .create({ ...expertBody("坏装配专家"), skillIds: [missing] })
      .catch((e) => e);
    expect(error).toBeInstanceOf(SkillNotFoundError);
    expect(error.details.field).toBe("skillIds");

    const listed = await ctx.catalog.listExperts({
      q: "坏装配专家",
      page: normalizePageQuery(),
    });
    expect(listed.total).toBe(0);
  });

  test("聚合更新省略字段不变，装配只递增一次 revision", async () => {
    const created = await ctx.expertService.create({
      ...expertBody("聚合更新专家"),
      skillIds: [skillIds[0]!],
    });
    const updated = await ctx.expertService.updateAggregate(created.id, 1, {
      duty: "只改职责",
      skillIds: [...skillIds].reverse(),
    });
    expect(updated.revision).toBe(2);

    const detail = await ctx.catalog.getExpert(created.id);
    expect(detail.name).toBe("聚合更新专家");
    expect(detail.duty).toBe("只改职责");
    expect(detail.skills.map((skill) => skill.id)).toEqual([...skillIds].reverse());
    expect(detail.revision).toBe(2);

    const stale = await ctx.expertService
      .updateAggregate(created.id, 1, { duty: "旧版本" })
      .catch((e) => e);
    expect(stale).toBeInstanceOf(RevisionConflictError);
    expect(stale.details.currentRevision).toBe(2);
  });

  test("聚合更新 Skill 目标无效时主体与 revision 全部回滚", async () => {
    const created = await ctx.expertService.create({
      ...expertBody("聚合回滚专家"),
      skillIds: [skillIds[0]!],
    });
    const missing = "0191f2f0-0000-7000-8000-000000000000";
    const error = await ctx.expertService
      .updateAggregate(created.id, 1, {
        duty: "不应写入",
        skillIds: [skillIds[1]!, missing],
      })
      .catch((e) => e);
    expect(error).toBeInstanceOf(SkillNotFoundError);
    expect(error.details.field).toBe("skillIds");

    const detail = await ctx.catalog.getExpert(created.id);
    expect(detail.duty).toBe("输出技术方案与任务拆分");
    expect(detail.skills.map((skill) => skill.id)).toEqual([skillIds[0]!]);
    expect(detail.revision).toBe(1);
  });

  test("聚合更新空对象被拒绝，不产生写入", async () => {
    const created = await ctx.expertService.create(expertBody("空更新专家"));
    const error = await ctx.expertService.updateAggregate(created.id, 1, {}).catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.details.field).toBe("body");
    expect((await ctx.catalog.getExpert(created.id)).revision).toBe(1);
  });

  test("删除专家级联装配关系，删除后不可读", async () => {
    const created = await ctx.expertService.create(expertBody());
    await ctx.expertService.setSkills(created.id, 1, [skillIds[0]!]);
    await ctx.expertService.delete(created.id, 2);

    const rows = await ctx.db.query("select 1 from expert_skill where expert_id = $1", [created.id]);
    expect(rows.length).toBe(0);
    const missing = await ctx.catalog.getExpert(created.id).catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundError);
  });
});

describe("专家读契约", () => {
  test("列表返回计数与人设，可按启停筛选", async () => {
    const created = await ctx.expertService.create(expertBody());
    await ctx.expertService.setSkills(created.id, 1, [skillIds[0]!]);
    await ctx.expertService.create({
      ...expertBody("评审专家"),
      color: "#dc2626",
      persona: ["独立"],
    });
    await ctx.expertService.setEnabled(created.id, 2, false);

    const disabled = await ctx.catalog.listExperts({
      enabled: false,
      page: normalizePageQuery(),
    });
    expect(disabled.total).toBe(1);
    expect(disabled.items[0]).toMatchObject({
      name: "方案设计专家",
      skillCount: 1,
      persona: ["全局观", "谨慎"],
    });
    expect(disabled.items[0]?.skills).toEqual([
      { id: skillIds[0]!, name: "CRES 技能" },
    ]);

    const all = await ctx.catalog.listExperts({ page: normalizePageQuery(), sort: "name" });
    expect(all.total).toBe(2);
    expect(all.items.map((item) => item.name)).toEqual(["方案设计专家", "评审专家"]);
  });

  test("列表专家 skills 最多返回前 3 个，按装配顺序", async () => {
    const extraSkills = [];
    for (const name of ["第三技能", "第四技能"]) {
      extraSkills.push(
        await ctx.skillService.create({
          name,
          categoryCode: "coding",
          description: "s",
          sections: { overview: "o", steps: "s", examples: "e", scripts: "sc", verification: "v" },
        }),
      );
    }
    const assembled = [...skillIds, ...extraSkills.map((skill) => skill.id)];
    const created = await ctx.expertService.create({
      ...expertBody("预览专家"),
      skillIds: assembled,
    });

    const page = await ctx.catalog.listExperts({
      q: "预览专家",
      page: normalizePageQuery(),
    });
    expect(page.total).toBe(1);
    expect(page.items[0]?.skillCount).toBe(4);
    expect(page.items[0]?.skills).toEqual([
      { id: assembled[0]!, name: "CRES 技能" },
      { id: assembled[1]!, name: "调用链分析" },
      { id: assembled[2]!, name: "第三技能" },
    ]);
    expect(created.revision).toBe(1);
  });

  test("列表支持名称检索、分页与排序", async () => {
    await ctx.expertService.create({ ...expertBody("expert-a"), color: "#111111" });
    await ctx.expertService.create({ ...expertBody("expert-b"), color: "#222222" });
    await ctx.expertService.create({ ...expertBody("expert-c"), color: "#333333" });

    const searched = await ctx.expertRead.list({ q: "EXPERT-A", page: normalizePageQuery() });
    expect(searched.total).toBe(1);
    expect(searched.items[0]?.name).toBe("expert-a");

    const page = await ctx.expertRead.list({
      page: normalizePageQuery(1, 1),
      sort: "name",
    });
    expect(page.total).toBe(3);
    expect(page.items.map((item) => item.name)).toEqual(["expert-b"]);
  });

  test("引用查询返回使用该 Skill 的专家", async () => {
    const created = await ctx.expertService.create(expertBody());
    await ctx.expertService.setSkills(created.id, 1, [skillIds[0]!]);

    const bySkill = await ctx.expertRead.listExpertsUsingSkill(skillIds[0]!);
    expect(bySkill).toEqual([{ id: created.id, name: "方案设计专家" }]);
  });

  test("批量引用查询返回全部 key、空数组与名称排序，且与单条一致", async () => {
    const unused = await ctx.skillService.create({
      name: "未引用技能",
      categoryCode: "docs",
      description: "无专家引用",
      sections: { overview: "o" },
    });
    const lower = await ctx.expertService.create(expertBody("expert-z"));
    const upper = await ctx.expertService.create(expertBody("Expert-a"));
    const other = await ctx.expertService.create(expertBody("expert-m"));
    await ctx.expertService.setSkills(lower.id, 1, [skillIds[0]!]);
    await ctx.expertService.setSkills(upper.id, 1, [skillIds[0]!, skillIds[1]!]);
    await ctx.expertService.setSkills(other.id, 1, [skillIds[1]!]);

    const batch = await ctx.expertRead.listExpertsUsingSkills([
      skillIds[0]!,
      skillIds[1]!,
      unused.id,
    ]);
    expect([...batch.keys()]).toEqual([skillIds[0]!, skillIds[1]!, unused.id]);
    expect(batch.get(unused.id)).toEqual([]);
    expect(batch.get(skillIds[0]!)).toEqual([
      { id: upper.id, name: "Expert-a" },
      { id: lower.id, name: "expert-z" },
    ]);
    expect(batch.get(skillIds[1]!)).toEqual([
      { id: upper.id, name: "Expert-a" },
      { id: other.id, name: "expert-m" },
    ]);
    for (const skillId of [skillIds[0]!, skillIds[1]!, unused.id]) {
      expect(batch.get(skillId)).toEqual(
        await ctx.expertRead.listExpertsUsingSkill(skillId),
      );
    }

    const duplicated = await ctx.expertRead.listExpertsUsingSkills([
      skillIds[0]!,
      skillIds[0]!,
    ]);
    expect(duplicated.size).toBe(1);
    expect(await ctx.expertRead.listExpertsUsingSkills([])).toEqual(new Map());
  });
});
