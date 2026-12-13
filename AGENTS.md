# 项目协作约定（agent 必读）

本文件只写「怎么做」的稳定规则。项目是什么见 `README.md`，文档放哪见 `docs/README.md`。

## 项目定位

AgentFlow 研发智能体工作流编排服务的编排侧：只提供 HTTP API（`/api/v1` + `/healthz`），不提供 CLI、SDK/库或产品 UI；Swagger UI 仅作为开发者文档，不是产品界面。UI 是独立项目 [`../agent-flow-ui`](../agent-flow-ui)，不在本仓库内；本仓库不包含、不启动、不修改 UI，也不以 UI 作为需求来源或验收前置。跨项目只按 REST 契约交互。

## 语言

- 文档、注释、commit message 用中文；代码标识符、API 名、目录名用英文。
- 文档、注释、commit message 中不为了节约 token 自创缩写；行业通用缩写（API、HTTP、JSON 等）和项目已定义 ID（REQ/SCN/CMP/T-）除外。新缩写首次出现写全称，或直接用全称。
- 结论必须能落到文件、命令输出或测试结果，不写「应该可以」。

## 技能（已安装于 `.agents/skills/`）

来源：`~/skills/af-dev-skill` v0.1（2026-10-23 整目录复制）。默认不手改正文，升级 = 覆盖同名目录，并在 `docs/history/decisions/` 记一条；2026-10-29 起本地试行「评审四档裁决」改动，与上游 v0.1 分叉，记录见 [`docs/history/decisions/2026-10-29-review-verdict-pilot.md`](docs/history/decisions/2026-10-29-review-verdict-pilot.md)，试点收口后决定回灌上游或回滚。2026-11-11 起另有「人工评审确认」术语统一，记录见 [`docs/history/decisions/2026-11-11-review-confirmation-terminology.md`](docs/history/decisions/2026-11-11-review-confirmation-terminology.md)。

| 技能 | 何时加载 |
|---|---|
| `req-scenario-spec` | 录需求、定场景、拆任务、多对话交接 |
| `design-before-coding` | 任何写 / 改代码前的组件级设计 |
| `arch-design-spec` | 动组件切分、公共契约、schema、数据所有权、分层依赖、热路径；定 P0–P3 与人工评审确认；评审裁决与冻结（四档） |
| `dev-execution-spec` | 动手到交付：模糊先问、验收、提交、工作区卫生；交付前裁决与合并门 |
| `doc-layout-spec` | 新建 / 移动 / 归档文档，核对文档树 |

阅读顺序：req → design → arch → dev → doc。纯设计任务加载前三个；落代码加 dev；只写 / 改文档才加载 doc。

## 本地工具链

- Bun 随项目放在 `.local/bun/bun`（2026-11-03 实测 1.4.4，arm64）；`.local/` 已在 `.gitignore`，不入库。
- 直接调用：`./.local/bun/bun --version`、`./.local/bun/bun run docs:check`。
- `package.json` 脚本内部会再调 `bun`（如 `docs:check`、`quality:report`），需先 `export PATH="$PWD/.local/bun:$PATH"`，再执行 `bun run <script>`。

## 门禁与纪律

- 改动级别与人工评审确认按 `arch-design-spec` 的 P0–P3 执行；未达到对应级别的要求，停在设计与确认，不抢先动手。
- 技术栈 D0 已定 Bun + PostgreSQL；运行形态与 ACP 执行模型等实际需求出现时另立设计，不预置。环境/工具类工序按本次改动定级，不按系统重要性套 P1 模板。
- 密钥只进 `.env`（已 ignore），不进 README、日志、注释、commit；提交前过 `git status` 与 `git diff --cached`。
- 代码改完运行 `bun run quality:report`；阈值、级别与反馈闭环见 `docs/playbook/code-health-rules.md`。报告里的 `ERROR` 表示工具失效或输入缺失，先修工具，不能当通过；需要按阈值卡门禁时运行 `bun run quality:gate`。存量基线是修复起点，不是新代码继续新增的理由。
- 一个 commit 一件事，绑定任务与场景 ID；不夹带无关重构、依赖升级或格式化。
- 删除、覆盖工作区、`git reset --hard`、`git clean`、对外发布，执行前必须确认。
- 临时文件只放 `docs/works/<工序>/`，不散落仓库根。
- dev 环境统一使用 `3101` 端口（`config/local.toml` + 仓库根 `dev-env.sh`），UI `3001`、client 观测面 `17891`；不要另起端口。local 环境由 `~/productive/agent-flow` 的 `af` 管理，不在本仓库。每次完成代码、契约或配置修改后立即重启对应进程，并验证 `/healthz` 与 `/openapi.yaml` 已是本次版本。`openapi.yaml` 在服务启动时只读取一次，改完不重启，Swagger 会继续显示旧契约；`dev-env.sh start/restart` 默认拉起三仓监听器自动 reload，`DEV_WATCH=0` 可关闭。健康检查必须直连本机：shell 里的 `ALL_PROXY` 不要用于 `127.0.0.1`。

## 记录与提问纪律

- 只写实际讨论、决定、验证过的内容；未做的、未验证的、未纳入范围的外部系统或后续安排，标为「待定 / 未验证 / 超出范围」，不写成结论或论据。
- 不为了章节齐全补写不存在的背景、数据、模块、计划或风险；记录重点放在要解决的问题、已定决策、边界和待定项，不以章节数量为目标。
- 概念、架构方向、设计、实现分层记录：概念层写问题、原则、边界、关键取舍；架构方向层写实例/进程、session、控制面/执行面；设计层写节点类型映射、prompt 组成、评审回退流程、状态机、并发闸门；实现层写 verdict JSON 字段、固定路径、状态字符串、工具目录等具体做法。概念文档不写实现细节，设计文档不写代码；实现细节必须有设计层依据。
- 提问前先过门槛：只有「答案会改变方案/范围/风险」「需要用户授权」「缺少无法推断的信息」「用户明确要求选择」才问；否则给默认方案、假设和影响，直接执行。
- 不在结尾为了收尾凑问题；没有问题就结束，不写「要不要我……」。

## 范围与决策（试行）

> 暂只在本项目生效，不回灌技能；观察若干工序后再评估。

- 开工先框定范围：本轮做什么、不做什么、需要你定什么。未立工序的小任务在对话里说清；立工序（无论改动级别）或跨会话，按 `doc-layout-spec` 写 `brief.md`，不另造一份范围文档。
- 范围扩展只在“任务目标之外”时默认避免：新阶段、新交付物、新表/schema、新依赖、新组件、新契约，不在本轮顺手做；确需做时说明“不做就无法交付”的理由和影响，按 `arch-design-spec` 的 P0–P3 改动级别与人工评审确认处理。
- “以后可能需要”分两种：未来功能/交付物不做，记入待定（跨工序→`plan/open-questions.md`；工序内→`brief.md`/`result.md`）；已知变化轴的隔离与低成本接缝属于当前设计，不算范围扩展。
- 实现深度改进只在“当前基线/取舍”下提出：超出当前基线（性能、验证、可维护性、错误处理）且有取舍时，不静默加、也不静默放弃；给 2–3 个选项、推荐、默认、代价和影响，按同一 P0–P3 改动级别与人工评审确认处理。规则已要求的质量项（契约、边界、验收基线）直接做，不当作审批题；跨出当前 diff 的改进按范围扩展处理。
- 需要拍板的决策由 agent 起草、用户选择；范围与优先级由用户定；无实质取舍、可逆的局部细节给默认并记录。

## 文档纪律

- 五态分离：`docs/requirements|plan|design|works|history`，位置即状态；每份文档带 frontmatter（`layer` / `module` / `status` / `updated`）。项目本地另有方法层 `docs/playbook/`（`layer: playbook`，`status: draft / current / deprecated`），不属于生命周期状态；上游 `doc-layout-spec` 合并前按项目本地扩展执行。
- 反占位：目录与文件在内容诞生时创建，不预建空目录、不预建索引行。
- 一处一事：同一事实只有一份权威文档，其余引用不复制；排期只在 `plan/roadmap.md`。
- 场景只引用 `REQ-` / `SCN-` / `CMP-` ID，不写文件行号。
- 生成物（如 `design/scenarios/_index.md`）标 `generated: true`，不手改。
- `docs:check` 已覆盖场景索引再生成；完整文档树的「路径 ↔ layer / status」校验仍是欠账，改完其他文档需人工核对。
