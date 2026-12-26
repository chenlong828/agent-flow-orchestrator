# 文档导航

本目录按「五态分离」组织：**位置即状态**——文档在哪一层，就处于什么生命周期。每份文档带 frontmatter（`layer` / `module` / `status` / `updated`），与所在目录对应。状态值域与归档规则见项目技能 `doc-layout-spec`。

## 首次阅读

1. [项目 README](../README.md)：定位、能力概览与快速开始
2. [系统架构](design/architecture.md)：系统形态、组件地图、依赖规则与数据所有权
3. [业务场景索引](design/scenarios/_index.md)：按领域、价值流与场景查看运行序和验证入口
4. [HTTP 契约](design/components/http-gateway/spec.md) · [执行面契约](design/contracts/executor-http-v3.md)：跨项目接口的权威定义
5. [路线图](plan/roadmap.md) · [开放问题](plan/open-questions.md) · [风险](plan/risks.md)：当前计划、待定项与已知风险
6. [协作约定](../AGENTS.md)：技能加载、门禁与提交纪律

## 文档树

```text
docs/
├── requirements/   需求：为什么做。一卡一文件（REQ-xxxx）。
├── plan/           调度：roadmap、risks、open-questions 三份固定文档。
├── design/         现行真相：系统现在是什么。
│   ├── architecture.md   系统级视图
│   ├── components/       一个组件一个目录，spec.md 写契约、数据与验证
│   ├── contracts/        跨项目契约（如执行面协议）
│   └── scenarios/        业务功能树与生成索引
├── playbook/       方法层：可复用的设计与工程判断
├── works/          执行：按工序建立的在办工作区（brief / result / review）
└── history/        记忆：冻结的决策、归档工序与被替代的文档
```

- `design/scenarios/` 按 `<领域>/<价值流>/<场景>/scenario.md` 组织；`_index.md` 是生成物（`generated: true`），不手改。
- `design/contracts/` 存放会被其他项目引用的跨项目契约；组件规格只引用它，不复制。
- `works/` 的工序收口后补 `result.md`，再整目录移入 `history/works/`；`history/` 除坑档案外冻结只读。

## 常见查找

- 某项能力怎么运转：先看[场景索引](design/scenarios/_index.md)，再读对应组件规格。
- 某个接口怎么调用：看 [HTTP 契约](design/components/http-gateway/spec.md)；运行时的 `/openapi.yaml` 是机器可读版本。
- 为什么这样设计：看 `history/decisions/`；那里保存背景与被否决方案，不作为现行设计依据。
- 正在做什么：看 `works/` 与[路线图](plan/roadmap.md)。
- 方法与约定：看 `playbook/` 与 [AGENTS.md](../AGENTS.md)。

## 维护约定

- 改动前先判断属于哪一态；`layer` 与目录、`status` 与对象类型、`module` 与模块必须一致。
- 一处一事：同一事实只保留一份权威文档，其他地方引用而不复制。
- 现行文档不引用已归档文档作为设计依据；历史只回答“怎么走到这里”。
- 改场景后运行 `bun run docs:index` 重新生成索引，提交前运行 `bun run docs:check`。该检查覆盖场景索引及其引用；完整文档树校验尚未自动化，其余文档需人工核对。
- `playbook/` 不属于五态生命周期，是项目本地的方法层（`layer: playbook`）。
