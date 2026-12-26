# AgentFlow · 编排服务（agent-flow-orchaster）

AgentFlow 研发智能体工作流编排服务的编排侧工程：目标是把「工作流定义 → 专家 / Skill / 工具装配 → 运行实例 → 效能数据」这条链路落成可运行、可验证的服务。

- 对外形态：只提供 HTTP API（`/api/v1` + `/healthz`），不提供 CLI、SDK/库或产品 UI；Swagger UI 仅作为开发者文档。
- UI 是独立项目（不在本仓库内）：[`../agent-flow-ui`](../agent-flow-ui)；跨项目只按 REST 契约交互，本仓库不包含、不启动、不修改 UI。
- 文档树：[`docs/`](docs/README.md)（五态分离，导航与阅读顺序见该页）
- 协作与门禁：[`AGENTS.md`](AGENTS.md)
- 技能：`.agents/skills/`（af-dev-skill v0.1，随仓库安装）

## 当前状态

控制面 **B1 资产注册中心**（Harness、工具、Skill、专家）与 **B3 工作流定义**已实现并通过验证：

- Bun 1.4.4 + PostgreSQL 18.4；模块化单体，18 个组件。
- 27 张表（含 `skill_category` 字典表）；6 个迁移（`0001_baseline.sql` 至 `0006_predefined_tasks.sql`，基线于 2026-12-03 折叠 0001–0016）。
- 93 个业务端点（B1 37 + B3 10 + 运行编排 19 + 工作流整体包 2 + 客户端工作区 6 + 文件图片原始读取 2 + 预定义任务与触发器绑定 17）+ `/healthz`，契约见 [`http-gateway/spec.md`](docs/design/components/http-gateway/spec.md)；运行时 `/openapi.yaml` 与 Swagger UI `/docs` 由 HTTP 组件直接提供。
- 客户端工作区：按 client 登记工作区（`workspace` 表），通过 `API-63`–`API-68` 列出/登记/解除工作区，并浏览/读取/新建 client 目录；目录操作要求 client 声明 `workspace-files` 能力。client 已按 [`client-workspace-files-v1`](../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md) 实现，并完成运行中 dev client serve 的真实联调（2026-12-19），UI 入口待接入。见 [`编排侧结果`](docs/works/2026-12-17-client-workspace-management/result.md)、[`收敛与联调结果`](docs/works/2026-12-19-workspace-files-convergence/result.md)。
- 文件图片原始字节预览：`API-69` / `API-70` 按已确认契约实现，前置条件为 client 声明 `file-preview-images` 能力（`O-12` / `W-04`）；client 施工提案见 [`client-proposal.md`](docs/works/2026-12-23-image-preview/client-proposal.md)，待 client 完成后补真实图片联调与 UI 接入交接。
- 预定义任务与触发器：`CMP-trigger` 维护定时触发器与持久触发事实，`CMP-predefined-task` 维护可复用的预定义任务、触发器内任务绑定、宏渲染与触发执行记录；预定义任务可绑定到多个触发器，绑定项只保存引用与启停；按固定 Harness + 工作区启动存量工作流，固定 `autoConfirm=false`，支持手动兜底执行。见 [`result.md`](docs/works/2026-12-23-scheduled-tasks/result.md)、[`设计`](docs/works/2026-12-23-scheduled-tasks/design.md)、[`UI 交接`](docs/works/2026-12-23-scheduled-tasks/ui-handoff.md)。
- Skill 包形态：内容是一个 zip（根 `SKILL.md`，可选 `scripts/`、`references/`），数据库只存 brief 与包指针；创建/更新走草稿保存，15 个 Skill 端点，`GET /skills/{id}/document` 输出全文。见 [`result.md`](docs/history/works/2026-10-28-skill-package/result.md)。
- 工作流整体导出/导入：`GET /workflows/{id}/bundle`、`POST /workflows/import-bundle`，按工作流打包图、专家与 Skill 原包；见 [`workflow-bundle/result.md`](docs/works/2026-12-08-workflow-bundle/result.md)。
- 开发者 API 文档：`/docs`（Swagger UI）与 `/openapi.yaml`，Swagger UI 资源已 vendor 到仓库，可离线使用。
- 演示种子：15 Skill / 13 专家 / 3 条流程（`TRUN-DEV-01`、`TRUN-DEV-02`、`WORKSPACE-01`），专家技能装配边 52 条；技能内容在 `scripts/seed-skills/`。不预置 Harness 与工具，Harness 由 client 首次 poll 自注册。
- 实现结果与验证记录：[`result.md`](docs/history/works/2026-10-24-db-backend-infra/result.md)。

B2 的 Key 管理、看板与 ACP 执行模型未实现；客户端工作区已实现编排侧与 client 侧并完成真实联调（2026-12-19），UI 入口待接入；预定义任务与触发器绑定已实现编排侧能力，UI 入口由独立项目接入。后续运行形态按实际需求另立工序，见 [`docs/plan/roadmap.md`](docs/plan/roadmap.md)。早期开放问题已关闭；当前只有 6 项 hold，见 [`docs/plan/open-questions.md`](docs/plan/open-questions.md)。

## 运行

项目内 Bun 不在全局 PATH 时，先加入当前 shell：

```bash
export PATH="$PWD/.local/bun:$PATH"
```

启动本地 PostgreSQL、执行迁移与种子：

```bash
bun run db:start
bun run db:migrate
bun run db:seed
```

启动 API（默认 `127.0.0.1:3100`；`dev` 监听文件改动自动重启，`start` 不监听）：

```bash
bun run dev
curl http://127.0.0.1:3100/healthz
```

本机端口被占用时，复制示例配置并修改端口：

```bash
cp config/local.example.toml config/local.toml
# 示例已写入 [server] port = 3100
bun run dev
curl http://127.0.0.1:3100/healthz
```

`config/local.toml` 已被 gitignore；也可以临时用 `PORT=3100 bun run dev` 覆盖。

## 常驻启动（自动拉起）

dev 环境（orchaster + client + UI）用仓库根目录的统一入口：

```bash
./dev-env.sh start
./dev-env.sh status
./dev-env.sh health
./dev-env.sh logs ui --follow
./dev-env.sh logs watch --follow
./dev-env.sh stop
```

`start` 会先确保共享 PG（调用 local 的 `af start pg`），再按 orchaster `3101` → UI `3001` → client `17891` 启动；UI 由脚本内置 supervisor 托管。`start`/`restart` 同时拉起三仓源码、契约与配置的监听器：orchaster/client 走各自的 `reload`，UI 由 supervisor 重启；监听日志在 `.local/dev-env/watch.log`，`DEV_WATCH=0` 可关闭，`./dev-env.sh watch|unwatch` 可单独控制。`stop` 默认不停共享 PG。健康检查统一绕过本机代理（curl 加 `--noproxy`，子进程注入 `NO_PROXY`），shell 里带 `ALL_PROXY` 也能正常启动。

只托管 orchaster 时仍可用：

```bash
./scripts/start-dev.sh start
./scripts/start-dev.sh status
./scripts/start-dev.sh logs --follow
./scripts/start-dev.sh reload
./scripts/start-dev.sh stop
```

默认健康检查 `http://127.0.0.1:3101`。换端口测试时用 `START_DEV_URL` 或显式 `--url`：

```bash
PORT=3102 START_DEV_URL=http://127.0.0.1:3102 ./scripts/start-dev.sh start
```

运行文件：`.local/run/orchestrator.pid`、`.local/logs/orchestrator.out`、`.local/logs/supervise.out`。

## API 文档

启动服务后打开：

- Swagger UI：`http://127.0.0.1:<port>/docs`（默认 3100；由 `config/local.toml` 或 `PORT` 决定）
- OpenAPI 文件：`http://127.0.0.1:<port>/openapi.yaml`

这是开发者 API 文档，不是产品 UI；不改变本仓库只提供 HTTP API 的边界。`Try it out` 会真实调用本地 API，更新/删除/装配操作会修改数据库数据。

验证：

```bash
bun run check                  # 交付前：typecheck + 全量测试 + 文档检查
bun test --max-concurrency=1   # 只跑全量测试
bun run typecheck              # 只跑 tsc --noEmit
```

配置优先级：代码默认值 < `config/default.toml` < `config/local.toml` < `process.env`（Bun 会自动把 `.env` 加载到 `process.env`）。`DATABASE_URL` 只从 `.env`/环境读取，不写入 TOML。`HOST`、`PORT`、`DEV_ACTOR`、`LOG_LEVEL` 与 `CONFIG_FILE` 见 [`config/spec.md`](docs/design/components/config/spec.md)。数据库连接默认 `postgres://postgres@127.0.0.1:54329/agentflow`。服务无登录/鉴权，只监听本机。

## 目录

```
.
├── AGENTS.md                 ← agent 协作规则、技能加载与门禁
├── .agents/skills/           ← 五个开发流程技能（项目级安装）
├── package.json              ← 运行、测试、迁移、种子脚本
├── tsconfig.json
├── config/                   ← default.toml、local.example.toml；local.toml 不入库
├── db/migrations/            ← 0001_baseline.sql、0002_run_hidden.sql、0003_workspace.sql；上线后只追加迁移
├── src/
│   ├── main.ts               ← 组合根与 Bun.serve
│   ├── core/kernel/          ← 错误、分页、ReferenceGuard、时钟/ID 端口
│   ├── core/config/          ← TOML + 环境变量合并与校验
│   ├── core/platform/        ← DB/事务、迁移、健康检查
│   └── components/           ← harness / tool / skill / expert / workflow / instance / scheduler / run / client-workspace / catalog / http-gateway
├── scripts/                  ← PostgreSQL 启停、迁移、种子
├── tests/                    ← 组件、HTTP 契约、旅程、架构、种子测试
└── docs/                     ← 五态文档树
```

`.local/` 保存 Bun / PostgreSQL 二进制与数据，已被 gitignore，不入库。
