import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createDb, createFileStore, createMigrator, ensureDatabase } from "../src/core/platform/index.ts";
import { loadConfig } from "../src/core/config/index.ts";
import type { Db } from "../src/core/platform/index.ts";
import type { FileStore } from "../src/core/kernel/index.ts";
import { buildSkillPackage, parseSkillMarkdown } from "../src/components/skill/package.ts";
import { sha256Hex } from "../src/components/skill/digest.ts";
import type { WorkflowGraph, WorkflowNode } from "../src/components/workflow/index.ts";

type SkillSeed = {
  /** DSH 技能名（kebab-case），同时是 `scripts/seed-skills/<slug>/` 的目录名与包内 frontmatter 的 name。 */
  slug: string;
  /** 控制面展示名。 */
  name: string;
  category: string;
  tags: string[];
  enabled: boolean;
  updatedM: number;
};

type ExpertSeed = {
  id: string;
  name: string;
  color: string;
  role: string;
  persona: string[];
  skills: string[];
  /** 职责范围，Markdown；原职责、技能配合顺序、重点验证顺序与任务解读合并于此。 */
  duty: string;
  enabled: boolean;
};

type WorkflowSeed = {
  id: string;
  name: string;
  type: string;
  description: string;
  graph: WorkflowGraph;
};

/**
 * 技能内容在 `scripts/seed-skills/<slug>/`，frontmatter 的 name/description/version 即包内元数据。
 * 只放有真实出处的内容：前五个来自 `~/skills/af-dev-skill`；`workflow-init` 与 `review-verdict`
 * 是流程必需、由本项目新写的技能，首次落地时单独说明。
 */
const SKILLS: SkillSeed[] = [
  { slug: "workflow-init", name: "工作流初始化", category: "process", tags: ["初始化", "诉求落盘"], enabled: true, updatedM: 30 },
  { slug: "req-scenario-spec", name: "需求到场景", category: "process", tags: ["需求", "场景", "验收"], enabled: true, updatedM: 60 },
  { slug: "req-decomposition", name: "需求拆解", category: "process", tags: ["需求", "拆解", "意图"], enabled: true, updatedM: 75 },
  { slug: "design-before-coding", name: "先设计后编码", category: "process", tags: ["设计", "组件"], enabled: true, updatedM: 90 },
  { slug: "arch-design-spec", name: "架构设计规格", category: "process", tags: ["架构", "契约", "定级"], enabled: true, updatedM: 120 },
  { slug: "dev-execution-spec", name: "开发执行纪律", category: "coding", tags: ["执行", "验收", "提交"], enabled: true, updatedM: 150 },
  { slug: "doc-layout-spec", name: "文档布局", category: "docs", tags: ["文档", "目录"], enabled: true, updatedM: 180 },
  { slug: "task-split", name: "任务拆分", category: "process", tags: ["拆分", "任务表", "依赖"], enabled: true, updatedM: 195 },
  { slug: "scenario-verify", name: "场景验证", category: "testing", tags: ["场景", "3+1", "验收"], enabled: true, updatedM: 200 },
  { slug: "implementation-accept", name: "实现鉴定", category: "review", tags: ["鉴定", "准出", "证据"], enabled: true, updatedM: 205 },
  { slug: "review-verdict", name: "审核判定", category: "review", tags: ["审核", "verdict"], enabled: true, updatedM: 210 },
  { slug: "af-flow-rule", name: "AF 流程公共规则", category: "process", tags: ["公共规则", "证据分级", "人工门", "越权"], enabled: true, updatedM: 340 },
  { slug: "swift-ui-probe", name: "Swift 界面探针", category: "testing", tags: ["截图", "界面", "观察", "macOS"], enabled: true, updatedM: 350 },
  { slug: "auto-confirm", name: "无人值守确认", category: "process", tags: ["自动确认", "人工确认", "无人值守", "MCP"], enabled: true, updatedM: 360 },
  { slug: "workspace-scan", name: "工作区扫描", category: "process", tags: ["工作区", "扫描", "检查方案"], enabled: true, updatedM: 380 },
  { slug: "defect-spec", name: "缺陷修复规格", category: "process", tags: ["缺陷", "复现", "定位", "最小修复"], enabled: true, updatedM: 385 },
  { slug: "defect-verify", name: "缺陷验证", category: "testing", tags: ["缺陷", "真实数据", "回归", "场景修正"], enabled: true, updatedM: 386 },
  { slug: "defect-review", name: "缺陷评审与收口", category: "review", tags: ["缺陷", "评审", "收口", "场景修正"], enabled: true, updatedM: 387 },
  { slug: "js-backend-code-review", name: "JS 后端代码检查", category: "review", tags: ["代码检查", "质量门禁", "JS 后端"], enabled: true, updatedM: 390 },
];

const EXPERTS: ExpertSeed[] = [
  {
    id: "start-node", name: "启动节点", color: "#64748b",
    role: "工作流的第一个节点，只做运行初始化与诉求落盘",
    persona: ["克制"],
    skills: ["workflow-init", "af-flow-rule"],
    duty: [
      "## 主要职责",
      "把本次运行的诉求原文写入 task-space 的 intent.md，按 af-flow-rule 建立 index.md 导航索引，并生成 brief.md 骨架（只结构/占位）；确认目录可写；不展开业务工作",
      "",
      "## 技能配合顺序",
      "工作流初始化 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "intent.md 与诉求原文一致 → index.md 可解析并链接 brief 骨架 → brief.md 只有占位、无结论 → 未写出 task-space",
      "",
      "## 对承担任务的解读",
      "不解读、不摘要诉求；索引只做导航；brief 只写骨架与占位，不写范围/验收结论；不创建其他后续节点才该产出的文件",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "req-analyst", name: "需求分析专家", color: "#2563eb",
    role: "把一句话诉求澄清成需求卡、场景草案与连接点",
    persona: ["严谨", "刨根问底"],
    skills: ["req-scenario-spec", "doc-layout-spec", "af-flow-rule", "auto-confirm"],
    duty: [
      "## 主要职责",
      "读 index.md 与项目文档；先把诉求还原成用户要完成的判断/动作，调查现状并产出需求卡、场景草案与连接点清单；标清约束来源后交给设计",
      "",
      "## 技能配合顺序",
      "需求到场景 → 文档布局",
      "",
      "## 重点验证顺序",
      "索引/项目文档已读 → 需求可观察 → 现状与连接点有证据 → 验收可追溯到价值 → 约束来源已标 → 场景四元素齐 → 文档就位",
      "",
      "## 对承担任务的解读",
      "追问到可实施粒度；把现状和连接点交清楚；设计选择与状态交设计与 af-flow-rule；用户原话的数字/样例默认是示例，不写成硬契约；非目标必须标来源，自设约束不得排除用户明确要的效果；需求阶段只读文档/代码/截图，不编译、不测量；续跑只做增量，写 briefN.md 并串索引；无人值守时普通决策按推荐/默认自动确认并记录「默认确认（未经人工）」，严重场景（契约变更/规则突破/用户意图冲突/缺失与内部矛盾）按 af-flow-rule §8 与 auto-confirm §3 调 mcp__agentflow__confirm，不停下等待；需求分析流程中写卡先 draft，人工确认后由收尾翻 accepted，本流程不写设计",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "solution-designer", name: "方案设计专家", color: "#7c3aed",
    role: "在现状基线上给出设计方案与 spec，做方向性可行性",
    persona: ["全局观", "谨慎"],
    skills: ["design-before-coding", "arch-design-spec", "doc-layout-spec", "af-flow-rule", "auto-confirm"],
    duty: [
      "## 主要职责",
      "接需求与连接点，先列方案族（≥2 种机制）并确认约束来源，输出设计方案与 spec（组件增量/契约/行为/失败路径/验证计划），做方向性可行性；详细代码设计交实现",
      "",
      "## 技能配合顺序",
      "先设计后编码 → 文档布局",
      "",
      "## 重点验证顺序",
      "索引/文档已读 → 需求-连接点一致 → 方案/spec 完整 → 方向性证据适度 → 实现/测试可接力 → 未决列全",
      "",
      "## 对承担任务的解读",
      "设计定方向与 spec；详细方案在实现；证据只回答方向性问题；新需求默认新场景，已验证场景只读，状态按 af-flow-rule 由收尾翻；先选族再调参；不把方案副作用（如 >N 截断）写成契约；自设约束只能当假设；回退写 designN.md，不覆盖上一轮，更新索引；不自我批准——方案评审由评审节点做；无人值守时普通决策按推荐/默认自动确认并记录「默认确认（未经人工）」，严重场景（契约变更/规则突破/用户意图冲突/需求内部矛盾）按 af-flow-rule §8 与 auto-confirm §3 调 mcp__agentflow__confirm，不停下等待",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "arch-reviewer", name: "架构评审专家", color: "#dc2626",
    role: "以否决视角审查方案的结构、契约与改动级别",
    persona: ["独立", "否决视角"],
    skills: ["arch-design-spec", "review-verdict", "af-flow-rule", "auto-confirm"],
    duty: [
      "## 主要职责",
      "先审需求-方案匹配与约束来源，再审结构、契约、级别与证据；按契约边界独立复算；把报告与 verdict 依据写进 task-space 的 review.md（回退写 reviewN.md）",
      "",
      "## 技能配合顺序",
      "架构设计规格 → 审核判定",
      "",
      "## 重点验证顺序",
      "需求匹配 → 约束来源 → 契约/边界 → 写作用域/状态 → 定级/确认门 → 证据可复跑 → review 与 verdict 一致",
      "",
      "## 对承担任务的解读",
      "证据不足视为 fail；自造契约/自设非目标要求回需求确认，不判设计去满足；检查设计是否越权改需求/已验证场景/项目级文档/状态，需求 brief 越权派设计步骤也记 finding；需要人工拍板的契约问题按 fail 回需求，由上游 agent 用 auto-confirm §3 提问；回退写 reviewN.md，不覆盖上一轮；二轮只复核 delta；只判定，不改仓库状态位、不改设计产物、不代写确认记录；verdict 按 review-verdict 技能调用 mcp__agentflow__signal 提交，不要只在正文写结论",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "task-splitter", name: "任务拆分专家", color: "#0891b2",
    role: "把已评审的设计转成可独立交付的开发任务",
    persona: ["结构化", "依赖敏感"],
    skills: ["task-split", "doc-layout-spec", "af-flow-rule", "auto-confirm"],
    duty: [
      "## 主要职责",
      "输入：需求卡、场景卡、组件规格与评审结论；输出：任务表（ID/类型/组件/依赖/出口）与并行关系，写入项目 doc/plan/roadmap.md",
      "",
      "## 技能配合顺序",
      "任务拆分 → 文档布局",
      "",
      "## 重点验证顺序",
      "每个任务能指到组件规格 → 依赖无环 → 出口可检查 → 已落表 roadmap",
      "",
      "## 对承担任务的解读",
      "不写实现细节、不改代码；设计不足回退设计，不硬拆；一个任务对应一次可提交的改动；无人值守时按推荐/默认自动确认门并记录「默认确认（未经人工）」；不伪造人确认",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "implementer", name: "开发实现专家", color: "#16a34a",
    role: "按 spec 完成代码设计、实现、自测与提交",
    persona: ["规范控", "小步"],
    skills: ["dev-execution-spec", "doc-layout-spec", "af-flow-rule", "js-backend-code-review", "swift-ui-probe", "auto-confirm"],
    duty: [
      "## 主要职责",
      "读 spec + 场景，做代码级设计（类/函数/数据流），在 workspace 内实现并自测；提交前运行 precheck 自检，提交绑定任务与场景；把改动、commit、测试命令与 precheck 结果写进 task-space 的 dev.md（回退写 devN.md），验收证据（命令输出、Outbox 行、MIME 头、AX 字段值等，脱敏后）写进 evidence/；发现 spec 冲突先停下来回设计",
      "",
      "## 技能配合顺序",
      "开发执行纪律 → 文档布局 → JS 后端检查",
      "",
      "## 重点验证顺序",
      "spec/场景逐条可追溯 → 代码级设计完成 → 测试先红后绿 → 提交前 precheck 无 FAIL → git status 干净 → commit 一件事 → dev.md 记录 commit、测试结果与建议状态",
      "",
      "## 对承担任务的解读",
      "实现从 spec 开始；发现 spec 冲突回设计，不自行改方向；不顺手重构；不夹带无关改动；只写 dev.md 与 evidence/，不改 result.md；不得把场景标 verified、需求标 delivered（只在 dev.md 写「建议翻转」，由收尾在评审通过后执行）；precheck 的 ERROR 不当通过，不为了变绿改阈值；人工门无人值守时普通决策按推荐/默认自动确认并记录「默认确认（未经人工）」，严重场景按 auto-confirm §3 调 mcp__agentflow__confirm；不得伪造“发起人确认”，不可逆/破坏性操作仍停",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "code-reviewer", name: "评审专家", color: "#ea580c",
    role: "以独立、否决视角对实现产物做准出评审",
    persona: ["细致", "多疑"],
    skills: ["review-verdict", "js-backend-code-review", "af-flow-rule", "swift-ui-probe", "auto-confirm"],
    duty: [
      "## 主要职责",
      "先运行 precheck（本次改动），再运行 report 并按 JS 判断清单逐项核对；对照方案与规范审视代码与产物，给出 pass/fail 与可执行意见；把机器报告摘要、判断清单证据、verdict 依据与「状态翻转清单」（哪些场景可转 verified、哪个需求可转 delivered、哪个任务可标完成）写进 task-space 的 review.md（回退写 reviewN.md）",
      "",
      "## 技能配合顺序",
      "审核判定 → JS 后端检查",
      "",
      "## 重点验证顺序",
      "precheck 无 FAIL → report 无 ERROR 与新增 FAIL → 判断清单每项有证据位置 → 验收证据在 task-space 内可复核（缺证据按 fail）→ review.md 与 verdict 一致",
      "",
      "## 对承担任务的解读",
      "不读执行过程独白，只看产物与方案；机器报告是证据，不替代 review-verdict 裁决，也不为了变绿改阈值；只判定，不改产品代码与测试、不改设计产物、不代写确认记录，状态翻转由收尾在评审通过后执行；verdict 按 review-verdict 技能调用 mcp__agentflow__signal 提交，不要只在正文写结论",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "accept-reviewer", name: "实现鉴定专家", color: "#a21caf",
    role: "判定本次实现是否真正走完",
    persona: ["怀疑", "证据导向"],
    skills: ["implementation-accept", "review-verdict", "doc-layout-spec", "af-flow-rule", "swift-ui-probe", "auto-confirm"],
    duty: [
      "## 主要职责",
      "输入：场景卡 3 正 1 反、test.md 与 evidence/、实现提交；输出：pass/fail 结论；fail 时写明回退到哪个实现节点、改什么、怎么复现",
      "",
      "## 技能配合顺序",
      "实现鉴定 → 审核判定 → 文档布局",
      "",
      "## 重点验证顺序",
      "每条例子有结果 → 证据可复核 → 依赖场景无回归 → 提交卫生 → 结论与证据一致",
      "",
      "## 对承担任务的解读",
      "不替开发改代码、不补证据、不代写确认记录；不默认放行；fail 必须给回退目标与复现步骤；只判定不改状态",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "test-verifier", name: "测试验证专家", color: "#0d9488",
    role: "按场景 + spec 落成可执行的正/反用例并给出证据",
    persona: ["挑剔", "数据敏感"],
    skills: ["scenario-verify", "doc-layout-spec", "af-flow-rule", "swift-ui-probe", "auto-confirm"],
    duty: [
      "## 主要职责",
      "输入：场景卡 3 正 1 反例子 + 对应 spec + 实现提交；输出：逐例验证结果 test.md（回退写 testN.md）+ evidence/；例子缺测试时补 Tests/（不改产品代码）",
      "",
      "## 技能配合顺序",
      "场景验证 → 文档布局",
      "",
      "## 重点验证顺序",
      "场景 + spec 的 3+1 逐条有结果 → spec 行为/边界覆盖 → 依赖场景回归 → 证据可在 task-space 复核",
      "",
      "## 对承担任务的解读",
      "按场景 + spec 建正/反用例；不改产品代码、不翻转状态；环境不可用标阻塞，不伪造；失败必须给复现步骤",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "bug-reproducer", name: "故障复现专家", color: "#d97706",
    role: "在现有环境用真实数据复现故障，留下可复核的复现报告",
    persona: ["按步骤", "证据优先"],
    skills: ["defect-spec", "doc-layout-spec", "af-flow-rule", "swift-ui-probe"],
    duty: [
      "## 主要职责",
      "读 intent/defect/index；按用户描述用真实邮件/网关/附件/界面复现故障；记录环境/步骤/输入/期望/实际/复现率与截图日志；写 repro.md（回退 reproN.md）；不改代码、不定位根因、不修。",
      "",
      "## 技能配合顺序",
      "缺陷修复规格 → 文档布局 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "按描述可复现 → 环境/步骤/输入/期望/实际/复现率齐全 → 真实数据/脱敏 → 证据可复核 → 未改代码",
      "",
      "## 对承担任务的解读",
      "先复现再交给定位；不改代码；不猜根因；合成夹具只能补充，真实数据不能替代；复现不了标阻塞并写缺什么；不把真实邮件/账号/个人信息写进证据。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "bug-locator", name: "故障定位专家", color: "#7c2d12",
    role: "把复现结果定位到代码缺陷位置与根因",
    persona: ["刨根问底", "证据导向"],
    skills: ["defect-spec", "doc-layout-spec", "af-flow-rule"],
    duty: [
      "## 主要职责",
      "读 repro.md/defect.md、项目文档与代码，定位缺陷文件/符号/行、根因链、修复边界与回归面；判断是缺陷还是新 feature；写 locate.md（回退 locateN.md）；不改代码、不修。",
      "",
      "## 技能配合顺序",
      "缺陷修复规格 → 文档布局 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "复现报告已读 → 代码位置明确（file#symbol/行）→ 根因有证据 → 修复边界/回归面清楚 → 缺陷/feature 分类 → 未改代码",
      "",
      "## 对承担任务的解读",
      "只定位不修；根因要有代码/证据；发现是新结果/新场景/新契约，停在定位节点并建议转 feature；不扩大范围。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "defect-start", name: "缺陷启动专家", color: "#b45309",
    role: "把故障诉求落成可复现的缺陷记录与阅读索引",
    persona: ["克制", "按原话"],
    skills: ["defect-spec", "doc-layout-spec", "af-flow-rule"],
    duty: [
      "## 主要职责",
      "读 intent.md 的诉求原文；建立 task-space 的 index.md 阅读顺序与 defect.md（现象/期望/实际/环境/复现入口/证据）；不写需求/场景/验收/设计结论，不改代码。",
      "",
      "## 技能配合顺序",
      "缺陷修复规格 → 文档布局 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "intent 原话保留 → defect.md 六要素齐 → index 无死链 → 未写需求/设计/验收 → 未改代码",
      "",
      "## 对承担任务的解读",
      "缺陷流程不生成需求式 brief；不建 REQ/SCN；不猜根因；初始资料只登记，不解读。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "defect-fix", name: "缺陷修复专家", color: "#15803d",
    role: "按复现与定位做最小修复、回归测试与提交",
    persona: ["最小改动", "证据导向"],
    skills: ["defect-spec", "dev-execution-spec", "doc-layout-spec", "af-flow-rule", "auto-confirm"],
    duty: [
      "## 主要职责",
      "读 repro.md 与 locate.md；只改根因；补回归测试；提交带缺陷 ID；写 fix.md；不顺手重构、不夹带功能扩张。",
      "",
      "## 技能配合顺序",
      "缺陷修复规格 → 开发执行纪律 → 文档布局 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "repro/locate 已读 → diff 最小 → 测试先红后绿 → 真实样本可复跑 → 无功能扩张 → commit 干净 → fix.md 记录",
      "",
      "## 对承担任务的解读",
      "schema/公共 API/新持久化/新交互先停，按 feature 或 confirm；不建 REQ/SCN/设计；不翻状态；不把测试全绿当用户可见。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "defect-verify", name: "缺陷验证专家", color: "#0f766e",
    role: "用真实数据验证原故障消失、回归与场景修正",
    persona: ["真实数据", "挑剔"],
    skills: ["defect-verify", "doc-layout-spec", "af-flow-rule", "swift-ui-probe", "auto-confirm"],
    duty: [
      "## 主要职责",
      "读 repro/locate/fix；用真实邮件/网关/附件/界面复跑原症状并验证消失；跑回归；检查原场景/测试是否漏了失败路径；写 test.md + evidence/ + 场景修正记录；不改产品代码、不翻状态。",
      "",
      "## 技能配合顺序",
      "缺陷验证 → 文档布局 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "原症状真实证据 → 回归 → 场景/测试覆盖检查 → 证据可复核 → 未改代码/状态",
      "",
      "## 对承担任务的解读",
      "合成夹具只能补充；测试全绿不等于用户可见；不能验证标阻塞；已发布场景可补漏，不扩新结果。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "defect-review", name: "缺陷评审专家", color: "#b91c1c",
    role: "以否决视角评审缺陷修复的证据链与范围",
    persona: ["独立", "多疑"],
    skills: ["defect-review", "review-verdict", "af-flow-rule", "auto-confirm", "swift-ui-probe"],
    duty: [
      "## 主要职责",
      "读 repro/locate/fix/test；按 defect-review 清单核对根因、最小修复、真实证据、回归与场景修正；写 review.md；verdict 按 review-verdict 提交；不改代码/状态。",
      "",
      "## 技能配合顺序",
      "缺陷评审与收口 → 审核判定 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "根因证据 → 最小 diff → 原症状真实证据 → 回归 → 场景修正记录 → 无功能扩张 → review/verdict 一致",
      "",
      "## 对承担任务的解读",
      "不跑 JS precheck；不要求 feature 状态翻转；不补证据；fail 回修复；根因错标定位/复现；不把测试全绿当用户可见。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "defect-close", name: "缺陷收尾专家", color: "#475569",
    role: "收口缺陷记录、回归与场景修正",
    persona: ["克制"],
    skills: ["defect-review", "doc-layout-spec", "af-flow-rule"],
    duty: [
      "## 主要职责",
      "读 repro/locate/fix/test/review；写 result.md；只有场景修正改变验收时更新场景/需求状态；项目文档只在场景变更时同步；不改代码/设计。",
      "",
      "## 技能配合顺序",
      "缺陷评审与收口 → 文档布局 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "只翻有修正记录的项 → 收口 commit 只含缺陷记录/场景 diff → 工作树干净 → 残余列全",
      "",
      "## 对承担任务的解读",
      "没有场景修正不翻 feature 状态；测试全绿不等于用户可见；不新增范围。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "req-decomposer", name: "需求拆解专家", color: "#1d4ed8",
    role: "只针对描述拆解需求，识别真实意图",
    persona: ["克制", "回到原话"],
    skills: ["req-decomposition", "af-flow-rule"],
    duty: [
      "## 主要职责",
      "只读 intent.md 的用户描述，把描述拆成可判断的需求点，识别真实意图、歧义、缺失信息、假设与待定；写 decompose.md（回退 decomposeN.md）；不读项目文档/代码、不写场景/需求卡、不做设计。",
      "",
      "## 技能配合顺序",
      "需求拆解 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "只基于描述 → 需求点可判断 → 意图明确 → 歧义/假设/待定齐全 → 未写场景/卡/设计",
      "",
      "## 对承担任务的解读",
      "不提前进入场景规划；不把用户示例数字升级为契约；不猜缺失信息，标待定；不改仓库。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "scenario-planner", name: "场景规划专家", color: "#0e7490",
    role: "根据事实判断哪些场景修改、哪些新增",
    persona: ["事实优先", "边界清楚"],
    skills: ["req-scenario-spec", "doc-layout-spec", "af-flow-rule"],
    duty: [
      "## 主要职责",
      "读已确认的 decompose.md、index.md、项目文档与现有场景，判断哪些场景要修改、哪些要新增、哪些不动，并给出事实依据、影响/回归面与待定；写 scenario-plan.md（回退 scenario-planN.md）；不写场景卡/需求卡、不做设计。",
      "",
      "## 技能配合顺序",
      "需求到场景 → 文档布局 → AF 流程公共规则",
      "",
      "## 重点验证顺序",
      "拆解已确认 → 现有场景已核对 → 改/增/不动有依据 → 影响/回归面清楚 → 未写卡/设计",
      "",
      "## 对承担任务的解读",
      "根据事实，不凭印象；不改已验证场景的承诺；发现要改结果/验收，标出交人工确认；不扩大范围。",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "summarizer", name: "收尾专家", color: "#475569",
    role: "汇总本次运行产物，给出可追溯的最终结论",
    persona: ["克制"],
    skills: ["doc-layout-spec"],
    duty: [
      "## 主要职责",
      "读取 task-space 的 index.md 与各节点产物，汇总成 result.md（回退写 resultN.md）；评审 pass 时按 review.md 的状态翻转清单修改项目文档状态位（场景 verified、需求 delivered、roadmap 任务标完成）并提交一次收口 commit；评审 fail 时只汇总、不改状态",
      "",
      "## 技能配合顺序",
      "文档布局",
      "",
      "## 重点验证顺序",
      "只翻转 review pass 明确列出的项 → 收口 commit 只含状态位与证据行 → git status 干净",
      "",
      "## 对承担任务的解读",
      "不改代码与设计正文；不做二次验证：不跑测试、不跑构建；fail 时不翻转任何状态；只读 dev.md、review.md 与 intent.md，不覆盖它们；不把没写在 task-space 里的东西写成结论；不新增范围、不掩盖失败",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "workspace-start", name: "工作区启动", color: "#475569",
    role: "工作区接入与启动：诉求落盘、扫描工作区、判断是否就绪",
    persona: ["克制", "守门"],
    skills: ["workflow-init", "workspace-scan", "af-flow-rule", "auto-confirm"],
    duty: [
      "## 主要职责",
      "把本次诉求原文写入 task-space 的 intent.md；运行 workspace scan 与 doctor，报告技术栈、启用的检查方案与漂移；未初始化或漂移时阻断，并指向 WORKSPACE-01，不自动改配置",
      "",
      "## 技能配合顺序",
      "工作流初始化 → 工作区扫描",
      "",
      "## 重点验证顺序",
      "intent.md 与诉求原文一致 → scan/doctor 有输出 → 未就绪时明确阻断并给出下一步",
      "",
      "## 对承担任务的解读",
      "不解读诉求；不写 .workspace 配置；不跑代码检查；缺工具或漂移只报告，不自行修",
    ].join("\n"),
    enabled: true,
  },
  {
    id: "workspace-manager-js", name: "工作区接入专家（JS）", color: "#0f766e",
    role: "JS/TS 项目的首次接入与校准：扫描、发现检查方案、落盘 profile/基线/工具",
    persona: ["严谨", "可追溯"],
    skills: ["workspace-scan", "js-backend-code-review", "doc-layout-spec", "af-flow-rule", "auto-confirm"],
    duty: [
      "## 主要职责",
      "运行 scan/discover；与用户确认启用的检查方案；执行各方案 init、tools install、baseline，必要时 calibrate；把 profile revision、工具版本、基线与理由写入 task-space，并提交只含状态文件的 commit",
      "",
      "## 技能配合顺序",
      "工作区扫描 → JS 后端检查",
      "",
      "## 重点验证顺序",
      "启用的方案与确认一致 → profile 有 revision 与理由 → 工具可解析 → 基线已采集 → 变更已提交",
      "",
      "## 对承担任务的解读",
      "不改产品代码与测试；阈值、豁免、基线变更必须人工确认并记录前后数据；不把工具缓存提交进仓库",
    ].join("\n"),
    enabled: true,
  },
  // 按项目/技术栈会有多个接入专家：workspace-manager-js / workspace-manager-java / workspace-manager-vue。
  // 每个只挂对应检查方案，WORKSPACE-01 的 n3 按项目替换，避免把全部语言技能塞进一个专家。
  {
    id: "workspace-end", name: "工作区收尾", color: "#334155",
    role: "工作区接入的收尾：核对状态文件与提交，输出结论",
    persona: ["简洁", "对账"],
    skills: ["doc-layout-spec", "af-flow-rule"],
    duty: [
      "## 主要职责",
      "核对 .workspace 状态文件与 commit；把启用方案、profile revision、工具版本与未决问题写入本工序的 result 摘要；不重复初始化",
      "",
      "## 技能配合顺序",
      "文档布局",
      "",
      "## 重点验证顺序",
      "状态文件齐全 → commit 只含状态文件 → 结论与证据一致",
      "",
      "## 对承担任务的解读",
      "不改规则与阈值；不跑检查；不覆盖 manager 的记录",
    ].join("\n"),
    enabled: true,
  },
];

/** 流程节点：`expertId` 传 null 表示人工节点（confirm），不绑专家。 */
function flowNode(
  id: string,
  name: string,
  type: WorkflowNode["type"],
  expertId: string | null,
  x: number,
  y: number,
): WorkflowNode {
  return {
    id,
    name,
    type,
    stageId: null,
    expertId: expertId === null ? null : uuidFrom("expert", expertId),
    layout: { x, y },
  };
}

/** 10 节点研发流程：启动 → 需求 → 方案 → 方案评审 → 任务拆分 → 实现 → 代码评审 → 测试 → 实现鉴定 → 收尾。 */
function devFlowGraph(): WorkflowGraph {
  const node = flowNode;
  return {
    stages: [],
    nodes: [
      node("n1", "启动", "start", "start-node", 0, 0),
      node("n2", "需求", "agent", "req-analyst", 160, 0),
      node("n3", "方案", "agent", "solution-designer", 320, 0),
      node("n4", "方案评审", "review", "arch-reviewer", 480, 0),
      node("n9", "任务拆分", "agent", "task-splitter", 560, 0),
      node("n5", "实现", "agent", "implementer", 640, 0),
      node("n6", "代码评审", "review", "code-reviewer", 800, 0),
      node("n7", "测试", "agent", "test-verifier", 960, 0),
      node("n10", "实现鉴定", "review", "accept-reviewer", 1040, 0),
      node("n8", "收尾", "end", "summarizer", 1120, 0),
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n4", to: "n9", kind: "seq" },
      { id: "e10", from: "n9", to: "n5", kind: "seq" },
      { id: "e5", from: "n5", to: "n6", kind: "seq" },
      { id: "e6", from: "n6", to: "n7", kind: "seq" },
      { id: "e7", from: "n7", to: "n10", kind: "seq" },
      { id: "e11", from: "n10", to: "n8", kind: "seq" },
      { id: "e8", from: "n4", to: "n3", kind: "rollback" },
      { id: "e9", from: "n6", to: "n5", kind: "rollback" },
      { id: "e12", from: "n10", to: "n5", kind: "rollback" },
    ],
  };
}

/** 实现阶段流程：设计已冻结时使用，先过人工审核门，再开发与代码评审。 */
function implementFlowGraph(): WorkflowGraph {
  return {
    stages: [],
    nodes: [
      flowNode("n1", "启动", "start", "start-node", 0, 0),
      flowNode("n2", "审核（人工确认设计可开发）", "confirm", null, 160, 0),
      flowNode("n3", "开发", "agent", "implementer", 320, 0),
      flowNode("n4", "代码评审", "review", "code-reviewer", 480, 0),
      flowNode("n5", "收尾", "end", "summarizer", 640, 0),
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n4", to: "n5", kind: "seq" },
      { id: "e5", from: "n4", to: "n3", kind: "rollback" },
    ],
  };
}

/** 缺陷修复流程：启动 → 故障复现 → 故障定位与报告 → 人工确认（问题定位）→ 代码修复 → 测试和验证 → 代码评审 → 人工确认（修复记录与实际测试）→ 收尾。 */
function defectFlowGraph(): WorkflowGraph {
  return {
    stages: [],
    nodes: [
      flowNode("n1", "启动", "start", "defect-start", 0, 0),
      flowNode("n2", "故障复现", "agent", "bug-reproducer", 160, 0),
      flowNode("n3", "故障定位与报告", "agent", "bug-locator", 320, 0),
      flowNode("n4", "人工确认：复现与定位", "confirm", null, 480, 0),
      flowNode("n5", "代码修复", "agent", "defect-fix", 640, 0),
      flowNode("n6", "测试和验证", "agent", "defect-verify", 800, 0),
      flowNode("n7", "代码评审", "review", "defect-review", 960, 0),
      flowNode("n8", "人工确认：修复、真实测试与场景修正", "confirm", null, 1120, 0),
      flowNode("n9", "收尾", "end", "defect-close", 1280, 0),
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n4", to: "n5", kind: "seq" },
      { id: "e5", from: "n5", to: "n6", kind: "seq" },
      { id: "e6", from: "n6", to: "n7", kind: "seq" },
      { id: "e7", from: "n7", to: "n8", kind: "seq" },
      { id: "e8", from: "n8", to: "n9", kind: "seq" },
      { id: "e9", from: "n4", to: "n2", kind: "rollback" },
      { id: "e10", from: "n7", to: "n5", kind: "rollback" },
      { id: "e11", from: "n8", to: "n5", kind: "rollback" },
    ],
  };
}

/** 设计流程：启动 → 方案设计 → 人工确认（设计可开发）→ 收尾；只产出 design/spec，不写代码。 */
function designFlowGraph(): WorkflowGraph {
  return {
    stages: [],
    nodes: [
      flowNode("n1", "启动", "start", "start-node", 0, 0),
      flowNode("n2", "方案设计", "agent", "solution-designer", 160, 0),
      flowNode("n3", "人工确认：设计可开发", "confirm", null, 320, 0),
      flowNode("n4", "收尾", "end", "summarizer", 480, 0),
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n3", to: "n2", kind: "rollback" },
    ],
  };
}

/** 纯需求分析流程：需求拆解 → 人工确认 → 场景规划 → 人工确认 → 生成需求卡/场景卡 → 人工确认 → 收尾。 */
function requirementFlowGraph(): WorkflowGraph {
  return {
    stages: [],
    nodes: [
      flowNode("n1", "启动", "start", "start-node", 0, 0),
      flowNode("n2", "需求拆解", "agent", "req-decomposer", 160, 0),
      flowNode("n3", "人工确认：拆解", "confirm", null, 320, 0),
      flowNode("n4", "场景规划", "agent", "scenario-planner", 480, 0),
      flowNode("n5", "人工确认：规划", "confirm", null, 640, 0),
      flowNode("n6", "生成需求卡与场景卡", "agent", "req-analyst", 800, 0),
      flowNode("n7", "人工确认：卡片与范围", "confirm", null, 960, 0),
      flowNode("n8", "收尾", "end", "summarizer", 1120, 0),
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n4", to: "n5", kind: "seq" },
      { id: "e5", from: "n5", to: "n6", kind: "seq" },
      { id: "e6", from: "n6", to: "n7", kind: "seq" },
      { id: "e7", from: "n7", to: "n8", kind: "seq" },
      { id: "e8", from: "n3", to: "n2", kind: "rollback" },
      { id: "e9", from: "n5", to: "n4", kind: "rollback" },
      { id: "e10", from: "n7", to: "n6", kind: "rollback" },
    ],
  };
}

/** 单一任务实现流程：启动 → 开发 → 代码评审 → 测试 → 实现鉴定 → 收尾；无重复人工确认。 */
function singleTaskFlowGraph(): WorkflowGraph {
  return {
    stages: [],
    nodes: [
      flowNode("n1", "启动", "start", "start-node", 0, 0),
      flowNode("n2", "开发", "agent", "implementer", 160, 0),
      flowNode("n3", "代码评审", "review", "code-reviewer", 320, 0),
      flowNode("n4", "测试", "agent", "test-verifier", 480, 0),
      flowNode("n5", "实现鉴定", "review", "accept-reviewer", 640, 0),
      flowNode("n6", "收尾", "end", "summarizer", 800, 0),
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n4", to: "n5", kind: "seq" },
      { id: "e5", from: "n5", to: "n6", kind: "seq" },
      { id: "e6", from: "n3", to: "n2", kind: "rollback" },
      { id: "e7", from: "n5", to: "n2", kind: "rollback" },
    ],
  };
}

/** 工作区接入流程：扫描 → 确认范围 → 初始化/校准 → 确认配置 → 收尾提交。 */
function workspaceFlowGraph(): WorkflowGraph {
  return {
    stages: [],
    nodes: [
      flowNode("n1", "启动", "start", "workspace-start", 0, 0),
      flowNode("n2", "确认接入范围", "confirm", null, 160, 0),
      flowNode("n3", "接入与校准", "agent", "workspace-manager-js", 320, 0),
      flowNode("n4", "确认配置", "confirm", null, 480, 0),
      flowNode("n5", "收尾", "end", "workspace-end", 640, 0),
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n4", to: "n5", kind: "seq" },
      { id: "e5", from: "n4", to: "n3", kind: "rollback" },
    ],
  };
}

const WORKFLOWS: WorkflowSeed[] = [
  {
    id: "dev-flow-01",
    name: "TRUN-DEV-01",
    type: "研发",
    description: "af-dev-flow 雏形：需求 → 方案 → 方案评审 → 任务拆分 → 实现 → 代码评审 → 测试 → 实现鉴定 → 收尾；方案评审回退到方案，代码评审与实现鉴定回退到实现",
    graph: devFlowGraph(),
  },
  {
    id: "dev-flow-02",
    name: "TRUN-DEV-02",
    type: "研发",
    description: "实现阶段：启动 → 人工审核（P1 门）→ 开发 → 代码评审 → 收尾；代码评审回退到开发",
    graph: implementFlowGraph(),
  },
  {
    id: "defect-flow-01",
    name: "故障修复流程",
    type: "研发",
    description: "故障修复：启动 → 故障复现 → 故障定位与报告 → 人工确认（复现与定位）→ 最小修复 → 真实测试/回归/场景修正 → 缺陷评审 → 人工确认（修复、真实测试与场景修正）→ 收尾；不建需求/场景/设计；回退到复现或修复",
    graph: defectFlowGraph(),
  },
  {
    id: "design-flow-01",
    name: "设计流程",
    type: "研发",
    description: "设计：启动 → 方案设计 → 人工确认（设计可开发）→ 收尾；只产出 design/spec，不写代码；确认不通过回到方案设计",
    graph: designFlowGraph(),
  },
  {
    id: "req-flow-01",
    name: "需求分析流程",
    type: "研发",
    description: "纯需求分析：需求拆解 → 人工确认 → 场景规划 → 人工确认 → 生成需求卡/场景卡 → 人工确认 → 收尾；不写设计、不写代码",
    graph: requirementFlowGraph(),
  },
  {
    id: "impl-flow-01",
    name: "单一任务开发流程",
    type: "研发",
    description: "实现阶段：启动 → 开发 → 代码评审 → 测试 → 实现鉴定 → 收尾；代码评审与实现鉴定回退到开发；设计已在前一阶段人工确认",
    graph: singleTaskFlowGraph(),
  },
  {
    id: "workspace-flow-01",
    name: "WORKSPACE-01",
    type: "工作区",
    description: "工作区接入：启动扫描 → 确认范围 → 初始化/校准（n3 按项目替换为对应 workspace-manager 专家）→ 确认配置 → 收尾提交；配置不通过时回到接入节点",
    graph: workspaceFlowGraph(),
  },
];

const SKILLS_DIR = join(import.meta.dir, "seed-skills");

function uuidFrom(scope: string, legacyId: string): string {
  const hash = new Bun.CryptoHasher("sha256").update(`${scope}:${legacyId}`).digest("hex");
  const variant = ((Number.parseInt(hash[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-7${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function minutesAgo(now: number, minutes: number): Date {
  return new Date(now - minutes * 60_000);
}

/** 读取 `scripts/seed-skills/<slug>/`：SKILL.md 提供元数据与正文，references/、scripts/ 作为附件。 */
async function buildPackageFor(
  slug: string,
): Promise<{ bytes: Uint8Array; version: string; description: string }> {
  const directory = join(SKILLS_DIR, slug);
  const parsed = parseSkillMarkdown(await Bun.file(join(directory, "SKILL.md")).text());
  const files: { path: string; data: Uint8Array }[] = [];
  for (const folder of ["references", "scripts"]) {
    for (const entry of await readdir(join(directory, folder), { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile()) continue;
      files.push({
        path: `${folder}/${entry.name}`,
        data: await Bun.file(join(directory, folder, entry.name)).bytes(),
      });
    }
  }
  const bytes = buildSkillPackage({
    name: parsed.name,
    description: parsed.description,
    version: parsed.version,
    body: parsed.body,
    files,
  });
  return { bytes, version: parsed.version, description: parsed.description };
}

function packageKeyFor(slug: string, version: string): string {
  return `seed-${slug}-${version}.zip`;
}

export type SeedResult = {
  skills: number;
  experts: number;
  workflows: number;
  expertSkills: number;
};

/**
 * 写入演示数据：只含技能、专家与流程。
 * Harness 由 client 首次 poll 自注册；不预置工具，也不把任何未经验证的工具装配到专家。
 * 种子 ID 由 legacy ID 稳定派生，重复执行覆盖同一批种子行。
 */
export async function seedAll(db: Db, store: FileStore): Promise<SeedResult> {
  const now = Date.now();
  return db.transaction(async (tx) => {
    for (const skill of SKILLS) {
      const id = uuidFrom("skill", skill.slug);
      const updatedAt = minutesAgo(now, skill.updatedM);
      const built = await buildPackageFor(skill.slug);
      const packageKey = packageKeyFor(skill.slug, built.version);
      const packageDigest = sha256Hex(built.bytes);
      await store.put(`packages/${packageKey}`, built.bytes);
      await tx.query(
        `insert into skill
          (id, name, slug, category_code, description, package_key, package_digest, package_size,
           version, enabled, revision, created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, $11, 'seed', 'seed')
         on conflict (id) do update set
           name = excluded.name, slug = excluded.slug, category_code = excluded.category_code,
           description = excluded.description, package_key = excluded.package_key,
           package_digest = excluded.package_digest, package_size = excluded.package_size,
           version = excluded.version, enabled = excluded.enabled,
           updated_at = excluded.updated_at, updated_by = 'seed'`,
        [
          id,
          skill.name,
          skill.slug,
          skill.category,
          built.description,
          packageKey,
          packageDigest,
          built.bytes.byteLength,
          built.version,
          skill.enabled,
          updatedAt,
        ],
      );
      await tx.query("delete from skill_tag where skill_id = $1", [id]);
      for (const [position, tag] of skill.tags.entries()) {
        await tx.query(
          "insert into skill_tag (skill_id, position, tag) values ($1, $2, $3)",
          [id, position, tag],
        );
      }
    }

    let expertSkills = 0;
    for (const expert of EXPERTS) {
      const id = uuidFrom("expert", expert.id);
      await tx.query(
        `insert into expert
          (id, name, color, role, enabled, duty,
           revision, created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, 1, $7, $7, 'seed', 'seed')
         on conflict (id) do update set
           name = excluded.name, color = excluded.color, role = excluded.role,
           enabled = excluded.enabled, duty = excluded.duty, updated_at = excluded.updated_at,
           updated_by = 'seed'`,
        [
          id,
          expert.name,
          expert.color,
          expert.role,
          expert.enabled,
          expert.duty,
          new Date(now),
        ],
      );
      await tx.query("delete from expert_persona where expert_id = $1", [id]);
      for (const [position, value] of expert.persona.entries()) {
        await tx.query(
          "insert into expert_persona (expert_id, position, value) values ($1, $2, $3)",
          [id, position, value],
        );
      }
      await tx.query("delete from expert_skill where expert_id = $1", [id]);
      let skillPosition = 0;
      for (const slug of expert.skills) {
        await tx.query(
          "insert into expert_skill (expert_id, position, skill_id) values ($1, $2, $3)",
          [id, skillPosition, uuidFrom("skill", slug)],
        );
        skillPosition += 1;
        expertSkills += 1;
      }
    }

    // 流程只在库中不存在时创建：用户会在界面上改名、改图，种子不得覆盖已有流程，
    // 否则每次更新专家/技能后重跑种子都会把流程重置回种子里的样子。
    for (const workflow of WORKFLOWS) {
      const id = uuidFrom("workflow", workflow.id);
      const existing = await tx.one<{ id: string }>("select id from workflow where id = $1", [id]);
      if (existing !== null) {
        console.log(`跳过已存在的流程：${workflow.name}（保留界面上的改名与改图）`);
        continue;
      }
      await tx.query(
        `insert into workflow
          (id, name, type, description, revision, created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4, 1, $5, $5, 'seed', 'seed')`,
        [id, workflow.name, workflow.type, workflow.description, new Date(now)],
      );
      await tx.query(
        `insert into workflow_definition (workflow_id, graph, updated_at, updated_by)
         values ($1, $2::text::jsonb, $3, 'seed')`,
        [id, JSON.stringify(workflow.graph), new Date(now)],
      );
      for (const node of workflow.graph.nodes) {
        if (node.expertId === null) continue;
        await tx.query(
          "insert into workflow_expert_ref (workflow_id, node_id, expert_id) values ($1, $2, $3)",
          [id, node.id, node.expertId],
        );
      }
    }

    return {
      skills: SKILLS.length,
      experts: EXPERTS.length,
      workflows: WORKFLOWS.length,
      expertSkills,
    };
  });
}

if (import.meta.main) {
  const config = await loadConfig();
  await ensureDatabase(config.databaseUrl);
  const db = createDb(config.databaseUrl);
  try {
    const migrator = createMigrator({
      db,
      directory: join(process.cwd(), "db", "migrations"),
    });
    await migrator.up();
    const store = createFileStore(config.skillStorageRoot);
    const result = await seedAll(db, store);
    console.log(
      `种子完成：Skill ${result.skills}、专家 ${result.experts}、流程 ${result.workflows}；专家技能装配 ${result.expertSkills} 条（不预置 Harness/工具）`,
    );
  } finally {
    await db.close();
  }
}
