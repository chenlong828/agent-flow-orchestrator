# AgentFlow 编排服务（agent-flow-orchaster）

AgentFlow 的编排侧服务：管理智能体能力资产（Harness、工具、Skill、专家），编排工作流定义，并驱动一次工作流运行从启动、节点推进、人工确认到归档的完整过程；同时负责任务调度、客户端工作区访问与定时执行。

本项目只提供 HTTP API（`/api/v1` 与 `/healthz`），不提供 CLI、SDK 或产品界面。产品界面与执行端分别是独立项目 `agent-flow-ui` 和 `agent-flow-client`：二者只通过 REST 契约与本服务协作。Swagger UI 是开发者文档，不是产品界面。

## 能力概览

### 能力资产

- **Harness**：执行节点目录。登记节点名称、类型、地址、并发上限与标签，并绑定执行端 `clientId` 与凭据；在线状态由调度器观测结果派生。
- **工具**：登记工具、参数与所属 Harness。
- **Skill**：以 zip 包交付（包内 `SKILL.md`，可选 `scripts/`、`references/`）。支持分类、标签、启停与检索；用草稿保存新包（上传或改名附件 → 保存发布），提供 `SKILL.md` 原文与整包下载。
- **专家**：角色定位、职责范围、人设与有序 Skill 装配。
- **读模型**：跨资产的列表、详情与引用投影统一由 `catalog` 提供；删除前检查引用。

### 工作流定义

- 工作流 CRUD、复制、图保存与校验；图包含阶段、节点、边、布局与视口。
- 7 种节点类型：可运行的 `start`、`agent`、`review`、`confirm`、`end`；`split`、`fanout` 已定义形状与校验，本期不可运行。
- DSL（JSON / YAML）导入导出；整体包（工作流、专家与 Skill 原包）导出与导入，导入时全部新建，不修改已有资产。

### 运行编排

- **启动**：指定工作流、Harness、client 工作区绝对路径、启动诉求与可选图片初始资料（PNG/JPEG/WebP/GIF，最多 8 张）；启动时冻结图快照与名称。
- **节点推进**：节点串行执行；`review` 判定失败或 `confirm` 驳回时沿回退边重跑祖先节点，`confirm` 等待外部决策，`timeout` 可续跑，运行可取消。
- **排队**：同一 client 工作区同一时刻只有一个 `running` 运行，其余排队；人工等待与超时续跑释放执行位，已答复的运行优先恢复；不同工作区可并行。
- **观测**：运行详情与列表、节点提示词记录、会话日志下载、运行文件/工作区文件读取、session 事件与 SSE；列表支持分页、按工作流/状态/客户端/工作区过滤、隐藏运行与按队列顺序排序。
- **归档**：终态运行下发归档指令，执行端上传 task-space 归档与日志副本。

### 执行调度

- 执行端通过 `/api/v1/executor/*` 轮询任务、回传结果、上传会话日志与归档、获取 Skill 包与图片初始资料。
- 至少一次投递语义：只有未回报的任务会重派；执行端上报的失败、超时与技能包摘要不匹配直接结算。结果到达前必须先上传会话日志。
- 任务状态、尝试次数、节点容量、技能集摘要与节点可用性共同约束派发；执行面的协议版本与鉴权在入口校验。

### 客户端工作区与文件访问

- 按 client 登记工作区（名称 + 绝对路径），可列出与解除登记；可浏览目录、读取文本、创建一级目录、读取图片原始字节。
- 文件访问要求 client 声明 `workspace-files` 能力，图片预览另需 `file-preview-images` 能力；能力缺失或 client 不在线时返回明确错误。

### 定时任务

- **定时触发器**：一次性、每天、每周、每两周、每月五种周期，按触发时区计算下一次触发时间，到期产生持久触发事实。
- **预定义任务**：可跨触发器复用的运行定义（工作流、Harness、工作区路径、intent 模板与宏）。
- **触发器任务绑定**：触发器内绑定多个预定义任务，可启停与手动执行；自动触发写入执行记录，并以 `autoConfirm=false` 启动运行，结果按 `runId` 查看。

## 架构速览

一个 Bun 进程 + 一个 PostgreSQL 数据库的模块化单体：18 个组件、27 张表、6 个迁移。对外有 93 个产品业务端点（`/api/v1`）、7 个执行面端点（`/api/v1/executor/*`）与 `/healthz`。

```text
agent-flow-ui ──── /api/v1 ────┐
                               ▼
                       CMP-http-gateway ── /docs、/openapi.yaml
                               │
  资产与定义   harness · tool · skill · expert · workflow · bundle
  运行与调度   run-orchestrator · scheduler · instance
  集成与定时   client-workspace · observability-client · trigger · predefined-task
  读模型       catalog
                               │
                kernel · config · platform ── PostgreSQL + 文件存储
                               ▲
agent-flow-client ── /api/v1/executor/* ──┘
                     轮询任务、回传结果、上传日志与归档
```

组件之间只通过公开契约交互，数据只有一个写入口。完整边界、依赖规则与数据所有权见[系统架构](docs/design/architecture.md)。

## 快速开始

需要 Bun 与 PostgreSQL。仓库内的开发脚本默认使用 `.local/bun` 的 Bun 与 `.local/pg` 的 PostgreSQL 可执行文件；使用其他 PostgreSQL 时，设置 `DATABASE_URL` 后跳过 `db:start`（默认连接 `postgres://postgres@127.0.0.1:54329/agentflow`）。

```bash
export PATH="$PWD/.local/bun:$PATH"              # Bun 未加入 PATH 时
bun install
cp config/local.example.toml config/local.toml   # 可选：示例端口 3100
bun run db:start
bun run db:migrate
bun run db:seed                                  # 可选：写入演示数据
bun run dev
```

未复制示例配置时默认监听 `127.0.0.1:3000`，复制后为 `3100`；`config/local.toml` 可继续覆盖端口。另开终端检查：

```bash
curl --noproxy 127.0.0.1 http://127.0.0.1:3100/healthz
```

- `bun run dev` 监听文件改动并自动重启；`bun run start` 不监听。
- `bun run db:seed` 写入 19 个 Skill、22 个专家、7 条工作流与 86 条专家技能装配。
- 启动后，Swagger UI 在 `http://127.0.0.1:<port>/docs`，OpenAPI 在 `http://127.0.0.1:<port>/openapi.yaml`；`Try it out` 会真实读写本地数据。

### 与 UI、执行端联合开发

相邻的 `agent-flow-client`、`agent-flow-ui` 与 `af` 管理的本地环境都就绪后，可用仓库根目录的统一入口启动三个项目：

```bash
./dev-env.sh start
./dev-env.sh status
./dev-env.sh health
./dev-env.sh logs orchaster --follow
./dev-env.sh stop
```

端口约定为 orchaster `3101`、UI `3001`、client 观测面 `17891`。`start`/`restart` 同时开启三仓的变更监听，`DEV_WATCH=0` 可关闭。只托管本仓库时使用 `./scripts/start-dev.sh`。

## 安全边界

本项目当前面向本机或受控网络使用：产品 API 没有登录鉴权，默认只监听 `127.0.0.1`；执行面鉴权默认处于开发期旁路模式（`EXECUTOR_AUTH=off`，允许 `X-Client-Id` 自注册）。对外暴露前需要开启执行面鉴权，并为产品 API 补上鉴权设计。

## 验证

```bash
bun run check                  # typecheck + 全量测试 + 文档检查
bun run typecheck              # 只跑类型检查
bun test --max-concurrency=1   # 只跑全量测试
bun run docs:check             # 检查场景索引与其引用
bun run quality:report         # 代码健康报告
bun run quality:gate           # 按规则阈值卡门禁
```

## 文档

- [文档导航](docs/README.md)：文档树、阅读顺序与维护约定
- [系统架构](docs/design/architecture.md)：系统形态、组件地图、依赖规则与数据所有权
- [HTTP 契约](docs/design/components/http-gateway/spec.md) · [执行面契约](docs/design/contracts/executor-http-v3.md)
- [业务场景索引](docs/design/scenarios/_index.md)（28 个场景）
- [路线图](docs/plan/roadmap.md) · [开放问题](docs/plan/open-questions.md)
- [协作约定](AGENTS.md)

## 目录结构

```text
.
├── src/
│   ├── main.ts                组合根与 HTTP 服务启动
│   ├── core/                  kernel（共享契约与端口）、config（启动配置）、platform（数据库、迁移、文件存储）
│   └── components/            15 个业务组件，另有 core 下 3 个基础组件（共 18 个组件）
├── db/migrations/             6 个迁移；0001 为基线，其后只追加
├── config/                    default.toml 与 local.example.toml；local.toml 不入库
├── scripts/                   迁移、种子、场景索引、质量报告与本地启停
├── tests/                     组件、HTTP 契约、场景旅程与架构护栏测试
├── docs/                      按五态组织的文档树
├── dev-env.sh                 编排服务、UI 与执行端的本地统一入口
├── AGENTS.md                  项目协作约定与门禁
└── README.md
```

`.local/` 保存 Bun、PostgreSQL 与运行数据，已被 gitignore，不入库；`config/local.toml` 与 `.env` 同样不入库。
