---
layer: works
module: run
status: closed
updated: 2026-12-10
---

# P2 影响规格：运行列表隐藏与分页

> 定级：P2（持久化字段 + 产品契约兼容扩展，跨 `CMP-run` / `CMP-http-gateway`）。
> 权威契约落点：实现后以 [`run/spec.md`](../../design/components/run/spec.md) 与 [`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) 为准；本文记录本次变更的取舍。

## 1 现状与缺口

| 能力 | 现状 | 缺口 |
|---|---|---|
| 运行列表分页 | `GET /runs` 返回 `{items,total,limit,offset}`，`limit` 默认 50、上限 200 | 后端已具备；UI 未使用 |
| 状态筛选 | `state` 只接受一个值 | 「进行中」= `created` + `running`，无法一次请求表达 |
| 列表可见性 | 无 | 已完成/demo 运行无法从默认列表排除，只能靠删除（本期不做） |
| 摘要 DTO | 无 `hidden` | UI 无法区分并展示「已隐藏」 |

后端已有分页，因此本工序不重复造分页协议；新增的是「可见性字段 + 批量写入口 + 多状态筛选」。UI 侧服务端分页未实现，属 `agent-flow-ui` 的 `OQ-9`（分页统一方案未裁定），勾选/分页器/翻页后 Tab 计数不在本工序交付范围；后端契约已就绪，裁定后可只改 UI 接入。

## 2 数据与所有权

| 数据 | 所有者 | 写入口 | 读方 |
|---|---|---|---|
| `workflow_run.hidden` | `CMP-run` | `RunService.setVisibility`（批量） | `RunService.list` / `get` 投影到 `RunSummary` / `RunDetail` |

- 仍是单写入口：HTTP 路由只调用 `CMP-run`，不直连表。
- `hidden` 是运行元数据，不参与状态机、节点推进、归档与实例占用判定；隐藏不会释放工作区。
- 不加 `hidden_at` / `hidden_by`：当前无登录与用户维度，记录操作者没有可靠语义；需要审计时另立需求。

## 3 数据库变更

迁移 [`0002_run_hidden.sql`](../../../db/migrations/0002_run_hidden.sql)：

```sql
alter table "workflow_run" add column "hidden" boolean default false not null;
create index "workflow_run_hidden_created_at_idx"
  on "workflow_run" ("hidden", "created_at" desc, "id" desc);
```

- 只加列与索引，不回填；存量行默认 `false`。
- 回滚方案：应用先回退到不读该列；字段可保留。若必须删除，另写迁移 `drop column`，不在本次自动执行。

## 4 契约 diff

### 4.1 `GET /api/v1/runs`（API-44）

请求新增：

| 参数 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `hidden` | `true` / `false` / `all` | `false` | `false` 只返回未隐藏；`true` 只返回已隐藏；`all` 返回两者 |
| `state` | `RunState`，可重复 | 不传 = 全部 | 多个值取并集；单值写法保持兼容 |

响应 `Page<RunSummary>` 新增项字段：

```ts
type RunSummary = {
  // 既有字段不变
  hidden: boolean; // 是否已从默认列表隐藏
};
```

`RunDetail` 继承 `RunSummary`，因此详情同样返回 `hidden`。

### 4.2 `PATCH /api/v1/runs`（新增 API-61）

请求：

```json
{ "runIds": ["<uuid>", "<uuid>"], "hidden": true }
```

- `runIds`：1–200 个 UUID，不得重复；`hidden`：布尔值，必填。
- 成功 `200`：

```json
{ "hidden": true, "updated": 2 }
```

- `updated` 是实际发生变化的行数；重复隐藏/取消隐藏为 `0`，仍返回 `200`（幂等）。
- 隐藏时任意一条运行不是 `done` → `409 invalid_state`，`details.reason = "run_not_done"`；整批不写入。
- 任一 runId 不存在 → `404 not_found`，`details = {resource:"运行", id:"<runId>"}`；整批不写入。
- 取消隐藏不限制状态。
- 不做单条专用端点；单条操作传一个 runId。

### 4.3 错误映射

| 场景 | 状态/错误码 |
|---|---|
| `hidden` 非 `true/false/all` | `400 validation_error`，`details.field=hidden` |
| `state` 含非法值 | `400 validation_error`，`details.field=state` |
| `runIds` 非数组/空/超 200/重复/非 UUID | `400 validation_error`，`details.field` 指向 `runIds` 或 `runIds[i]` |
| `hidden` 缺失或非布尔 | `400 validation_error` |
| 隐藏未结束运行 | `409 invalid_state`，`details.reason=run_not_done` |
| runId 不存在 | `404 not_found` |

## 5 服务契约 diff（`CMP-run`）

```ts
type RunVisibility = "visible" | "hidden" | "all";

type RunQuery = {
  workflowId?: string;
  states?: RunState[];      // 原 state 单值改为数组；不传 = 全部
  hidden?: RunVisibility;   // 缺省 visible
  page: PageQuery;
};

type RunVisibilityPatch = {
  runIds: string[];
  hidden: boolean;
};

type RunVisibilityResult = {
  hidden: boolean;
  updated: number;
};

type RunService = {
  list(query: RunQuery): Promise<Page<RunSummary>>;
  setVisibility(input: RunVisibilityPatch): Promise<RunVisibilityResult>;
};
```

不变量：

- `list` 默认 `hidden = "visible"`，结果排序固定 `created_at desc, id desc`。
- `setVisibility` 在一个事务内先 `select ... for update` 全部目标行，再校验缺失与状态，最后统一更新；不存在部分成功。
- 只允许 `hidden=true` 时目标状态为 `done`；`hidden=false` 不限制。
- 隐藏写入 `updated_at`，不改 `state`、`outcome`、`current_node_id`、`archive_state`、`finished_at`。

## 6 查询计划与规模

- 默认列表：`where hidden = false [and workflow_ref_id = ...] [and state = any(...)] order by created_at desc, id desc limit/offset`。
- 新增索引 `(hidden, created_at desc, id desc)` 服务默认列表；按 `workflowId` 或状态过滤时走过滤列，当前数据量（千级）不额外建组合索引，量级上来后再按实际执行计划补。
- 不计入热路径：列表是普通读接口，无轮询强制要求；写接口是低频人工操作。

## 7 测试计划

| 层级 | 用例 | 断言 |
|---|---|---|
| 数据库 | `tests/db/schema.test.ts` | 迁移列表为 `0001` + `0002`；`hidden` 列存在、`not null`、默认 false；索引存在 |
| 服务/HTTP | `tests/components/http-gateway/run-visibility.test.ts` | 默认过滤、`hidden=true/all`、详情带 `hidden`、批量隐藏/取消隐藏、幂等、多状态、分页 total/offset、`409`/`404`/`400` |
| OpenAPI | `tests/components/http-gateway/openapi.test.ts` | 50 path、68 operation、`x-api-count=67`；`PATCH /runs` 存在 |
| 字段白名单 | `tests/components/http-gateway/openapi-fields.test.ts` | `RunVisibilityPatch` 与 `RUN_VISIBILITY_FIELDS` 一致 |
| 场景 | `TC-RUN-025`～`028` | 映射到上述 4 组行为，场景 `verified` |

## 8 兼容性与发布

- 未隐藏任何记录时，默认列表与当前完全一致；只新增响应字段，不移除、不改名。
- 唯一的默认行为变化：调用方创建/隐藏过记录后，不传 `hidden` 将看不到隐藏项。这是本需求的目标行为，已在 REQ 中确认。
- 部署顺序：先执行迁移，再启动新版本；旧版本忽略新列可继续运行。
- 本地 dev 服务需重启以加载新迁移与 OpenAPI；重启后核对 `/healthz` 与 `/openapi.yaml`。

## 9 未决与不做

- 不做按用户隔离的隐藏（无鉴权/账号）。
- 不做「隐藏全部已结束」服务端一键语句；UI 按当前筛选页批量提交 runId，避免误伤未加载记录。
- 不做自动过期取消隐藏；需要时由用户显式取消。
- 不做工作流列表的同类隐藏；如后续需要另立需求。
