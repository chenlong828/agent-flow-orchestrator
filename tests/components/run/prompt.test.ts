import { describe, expect, test } from "bun:test";
import { composeNodePrompt, type PromptExpert } from "../../../src/components/run/prompt.ts";
import type { WorkflowNode } from "../../../src/components/workflow/index.ts";

const expert: PromptExpert = {
  name: "执行专家",
  role: "实现",
  persona: ["严谨"],
  duty: "## 主要职责\n完成任务\n\n## 重点验证顺序\n先读后写",
};

function node(type: WorkflowNode["type"]): WorkflowNode {
  return { id: "n1", type, name: "节点", stageId: "s1", expertId: "e1" };
}

function promptFor(type: WorkflowNode["type"], hasSkills = false): string {
  return composeNodePrompt({ node: node(type), expert, taskSpacePath: "/work/task-space", hasSkills });
}

describe("节点 prompt 组成", () => {
  test("agent 列出六类严重场景，并指向 auto-confirm 默认确认", () => {
    const prompt = promptFor("agent");
    expect(prompt).toContain(
      "[确认通道] 仅严重场景调用 mcp__agentflow__confirm：契约变更、规则突破、不可逆/外部副作用、P0/P1、用户意图冲突、关键信息缺失；",
    );
    expect(prompt).toContain("普通决策按 auto-confirm §2 默认确认，不打断人。");
    expect(prompt).not.toContain("评审节点仅在");
  });

  test("review 使用严格确认通道：只澄清口径、不外包判断、一次一问、仍须提交 verdict", () => {
    const prompt = promptFor("review");
    expect(prompt).toContain(
      "[确认通道] 评审节点仅在「必须澄清已 accepted 需求/契约口径，且该口径直接决定 verdict」时调用 mcp__agentflow__confirm；",
    );
    expect(prompt).toContain("不得把评审判断本身交给人，不得用 confirm 代替 review_verdict；");
    expect(prompt).toContain("一次一个问题；回答后仍须自行提交 verdict。");
    expect(prompt).not.toContain("仅严重场景");
  });

  test("start / end / confirm 不出现确认通道文案", () => {
    for (const type of ["start", "end", "confirm"] as const) {
      expect(promptFor(type)).not.toContain("[确认通道]");
    }
  });

  test("review prompt 仍保留任务头、task-space 与专家块", () => {
    const prompt = promptFor("review");
    expect(prompt).toContain("[agent-flow工作流任务]");
    expect(prompt).toContain("本次任务执行相关记录的 task-space：/work/task-space");
    expect(prompt).toContain("[专家]");
    expect(prompt).toContain("名称：执行专家");
  });

  test("空技能集不引导模型跟随 Skill", () => {
    const prompt = promptFor("agent");
    expect(prompt).toContain("[输出要求] 无特别要求。");
    expect(prompt).not.toContain("跟随Skill");
    expect(prompt).not.toContain("跟随 Skill");
    expect(prompt).not.toContain("Skill");
  });

  test("有技能集时保留跟随 Skill 的输出要求", () => {
    const prompt = promptFor("agent", true);
    expect(prompt).toContain("[输出要求] 无特别要求，跟随Skill执行。");
  });

  test("专家块输出 Markdown 职责范围，不再输出已并入的旧标签", () => {
    const prompt = promptFor("agent");
    expect(prompt).toContain("角色：实现");
    expect(prompt).toContain("性格：严谨");
    expect(prompt).toContain("职责范围：\n## 主要职责\n完成任务");
    expect(prompt).not.toContain("职责：");
    expect(prompt).not.toContain("验证顺序：");
    expect(prompt).not.toContain("注意事项：");
  });

  test("回退重跑声明第几次进入，并不再拼专家块", () => {
    const prompt = composeNodePrompt({
      node: node("agent"),
      expert,
      taskSpacePath: "/work/task-space",
      hasSkills: false,
      entry: { kind: "review_fail", fromName: "审核", visit: 2, reason: "再改" },
    });
    expect(prompt).toContain("[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。");
    expect(prompt).toContain("驳回理由：再改");
    expect(prompt).not.toContain("[专家]");
    expect(prompt).not.toContain("名称：执行专家");
  });

  test("人工确认续跑不再拼专家块，只保留人工确认块", () => {
    const prompt = composeNodePrompt({
      node: node("review"),
      expert,
      taskSpacePath: "/work/task-space",
      hasSkills: false,
      confirmation: { question: "口径按 A 还是 B？", decision: "pass", comment: "按 A" },
    });
    expect(prompt).toContain("[人工确认]");
    expect(prompt).toContain("人工决定：通过");
    expect(prompt).not.toContain("[专家]");
    expect(prompt).not.toContain("名称：执行专家");
  });

  test("回退重入显式 includeExpertBlock=true 重新拼专家块，位于进入块之后且前有空行", () => {
    const prompt = composeNodePrompt({
      node: node("agent"),
      expert,
      taskSpacePath: "/work/task-space",
      hasSkills: false,
      entry: { kind: "review_fail", fromName: "审核", visit: 2, reason: "再改" },
      includeExpertBlock: true,
    });
    expect(prompt).toContain("[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。");
    expect(prompt).toContain("驳回理由：再改");
    expect(prompt).toContain("[专家]");
    expect(prompt).toContain("名称：执行专家");
    expect(prompt).toContain("[确认通道]");
    expect(prompt).toContain("[输出要求]");
    expect(prompt).not.toContain("[人工确认]");
    const entryIndex = prompt.indexOf("[本次进入]");
    const expertIndex = prompt.indexOf("[专家]");
    expect(entryIndex).toBeGreaterThan(-1);
    expect(expertIndex).toBeGreaterThan(entryIndex);
    expect(prompt.slice(prompt.indexOf("驳回理由：再改"), expertIndex)).toBe("驳回理由：再改\n\n");
  });

  test("显式 includeExpertBlock=false 时不拼专家块（即使非回退进入）", () => {
    const prompt = composeNodePrompt({
      node: node("agent"),
      expert,
      taskSpacePath: "/work/task-space",
      hasSkills: false,
      includeExpertBlock: false,
    });
    expect(prompt).toContain("[agent-flow工作流任务]");
    expect(prompt).toContain("[输出要求]");
    expect(prompt).not.toContain("[专家]");
    expect(prompt).not.toContain("名称：执行专家");
  });

  test("回退重入 includeExpertBlock 缺省仍沿用旧行为：不拼专家块", () => {
    const prompt = composeNodePrompt({
      node: node("agent"),
      expert,
      taskSpacePath: "/work/task-space",
      hasSkills: false,
      entry: { kind: "confirm_reject", fromName: "确认", visit: 3, reason: "返工" },
    });
    expect(prompt).toContain("[本次进入] 人工在「确认」节点驳回，本节点第 3 次进入（被回退重跑）。");
    expect(prompt).not.toContain("[专家]");
  });

  test("初始资料图片-only：保留 read_image 提示与 start 写 intent.md，不出现附件提示", () => {
    const prompt = composeNodePrompt({
      node: node("start"),
      expert,
      taskSpacePath: "/work/task-space",
      hasSkills: false,
      intentMarkdown: "按图实现",
      inputs: [{ name: "a.png", mediaType: "image/png", sizeBytes: 128 }],
    });
    expect(prompt).toContain("[初始资料] 本次启动带 1 个初始资料（图片 1 个、附件 0 个），位于 <task-space>/inputs/：");
    expect(prompt).toContain("- a.png（image/png，128 字节）");
    expect(prompt).toContain("图片需要用 read_image 读取上面的绝对路径；同一张图只读一次，不要凭文件名猜测内容。");
    expect(prompt).not.toContain("附件按上面的绝对路径读取");
    expect(prompt).toContain("把这份清单写入 intent.md 的「初始资料」一节。");
  });

  test("初始资料附件-only：不出现 read_image，出现附件路径提示", () => {
    const prompt = composeNodePrompt({
      node: node("agent"),
      expert,
      taskSpacePath: "/work/task-space",
      hasSkills: false,
      inputs: [{ name: "note.md", mediaType: "text/markdown", sizeBytes: 12 }],
    });
    expect(prompt).toContain("[初始资料] 本次启动带 1 个初始资料（图片 0 个、附件 1 个）");
    expect(prompt).toContain("- note.md（text/markdown，12 字节）");
    expect(prompt).not.toContain("read_image");
    expect(prompt).toContain("附件按上面的绝对路径读取，不要凭文件名猜测内容，也不要修改原文件。");
    expect(prompt).not.toContain("把这份清单写入 intent.md");
  });

  test("初始资料图片与附件混合：两类提示都输出，未知 mediaType 按附件计数", () => {
    const prompt = composeNodePrompt({
      node: node("start"),
      expert,
      taskSpacePath: "/work/task-space",
      hasSkills: false,
      intentMarkdown: "混合",
      inputs: [
        { name: "a.png", mediaType: "image/png", sizeBytes: 10 },
        { name: "b.zip", mediaType: "application/zip", sizeBytes: 20 },
        { name: "c.bin", mediaType: "application/x-custom", sizeBytes: 30 },
      ],
    });
    expect(prompt).toContain("[初始资料] 本次启动带 3 个初始资料（图片 1 个、附件 2 个）");
    expect(prompt).toContain("- a.png（image/png，10 字节）");
    expect(prompt).toContain("- b.zip（application/zip，20 字节）");
    expect(prompt).toContain("- c.bin（application/x-custom，30 字节）");
    expect(prompt).toContain("图片需要用 read_image 读取上面的绝对路径");
    expect(prompt).toContain("附件按上面的绝对路径读取");
    expect(prompt).toContain("把这份清单写入 intent.md 的「初始资料」一节。");
  });

  test("prompt 超过 maxPromptBytes 仍抛 PayloadTooLargeError（含显式专家块）", () => {
    expect(() =>
      composeNodePrompt({
        node: node("agent"),
        expert: { ...expert, duty: "长".repeat(1024 * 1024) },
        taskSpacePath: "/work/task-space",
        hasSkills: false,
        entry: { kind: "review_fail", fromName: "审核", visit: 2, reason: "再改" },
        includeExpertBlock: true,
      }),
    ).toThrow();
  });
});
