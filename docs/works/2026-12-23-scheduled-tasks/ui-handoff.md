---
layer: works
module: global
status: active
updated: 2026-12-26
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# UI 交接：预定义任务与可扩展触发器

> 面向 `agent-flow-ui` 的“预定义任务 / 触发器”管理入口。2026-12-26 按用户纠正更新模型：原“计划任务”改名**预定义任务**，不再带触发器绑定；在**触发器**里选择预定义任务并建立**触发器任务绑定**，绑定项只保存引用与启停，不接受字段覆盖。周期仍归触发器；未来可有多种触发器，`type` + `config` 是外部对接扩展点。
>
> 后端 `API-71`–`API-87` 已实现；契约权威：[`CMP-http-gateway`](../../design/components/http-gateway/spec.md) §4.1.3、§5.11；领域规则见 [`CMP-trigger`](../../design/components/trigger/spec.md)、[`CMP-predefined-task`](../../design/components/predefined-task/spec.md)。运行时 [`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml) 可直接生成客户端类型。
>
> 本仓库不改 UI 与 BFF。`agent-flow-ui/docs` 尚未发现预定义任务/触发器相关需求或场景，UI 侧需要新立 REQ/SCN；本文是接口与交互交接。

## 1 目标与页面清单

三个可管理的对象，不等于三个都要做完整独立页面：

- **预定义任务**：可复用的任务定义，保存名称、工作流、Harness、工作区路径、intent 模板；**没有** `triggerId`、`enabled` 或 `autoConfirm`。
- **触发器**：描述何时触发。本期只有定时器；结构上保留 `type` + `config` 的外部扩展点。
- **触发器任务绑定**：触发器里的一个引用项，指向预定义任务，并带自己的 `enabled` 与 `revision`；它不覆盖工作流、Harness、工作区或 intent 模板。

建议一级入口“预定义任务”和“触发器”分别管理；触发器详情页包含“已绑定的任务”列表，从预定义任务列表选择后绑定。原交接中的“计划任务”一级页面和 `triggerId` 字段取消。

用户流程：创建预定义任务 → 创建/打开触发器 → 在触发器里选择预定义任务并绑定 → 查看各绑定的启停和触发器的“下一次触发” → 到期后在绑定下查看执行记录 → 打开 `runId` 对应运行看真实状态与结果；必要时对单个绑定“立即执行”。

需要记住的后端语义：

- 自动触发固定 `autoConfirm=false`；**不要做自动确认开关**。人工确认由现有运行编排处理。
- 每次触发都新建 run；不检查上一轮运行是否在排队、执行或等待人工。上一轮 `waiting_confirm` / `waiting_resume` 不阻塞下一次触发。
- 一个触发器可绑定多个预定义任务；同一个预定义任务可被多个触发器绑定，各绑定有独立执行记录与运行。
- 服务停机期间错过的触发**不补跑**。
- 手动执行从单个**触发器任务绑定**发起：立即启动 run；可选一个只用于宏渲染的时间；**不写触发执行记录**，绑定或触发器停用仍可执行。
- 自动执行记录只到“运行是否创建成功”；运行状态、人工节点、最终结果仍读现有运行详情（`API-43`，`GET /api/v1/runs/{id}`）。
- 没有预定义任务搜索 `q`、没有按触发器查询任务数的字段，也没有触发器触发事实历史页。

## 2 页面建议与展示

### 2.1 预定义任务页

- 列表：名称、工作流、Harness、工作区路径、更新时间、操作（编辑、删除）。**没有启停开关**（启停属于绑定）；列表不含 intent 模板。
- 新建/编辑：名称、工作流、Harness、工作区路径、intent 模板。
- 列表支持 `workflowId`、`harnessId` 过滤和分页；默认按更新时间倒序；`limit` 默认 50、最大 200。
- 预定义任务的名称唯一（大小写不敏感），名称冲突 409 `name_conflict`。
- 删除预定义任务时，只要仍被任何触发器绑定引用就 409 `referenced`（`references[].type=trigger`）。UI 应能显示所引用触发器的名称/ID；没有单独的反查端点，不能在加载任务时可靠显示“绑定数”。
- 修改预定义任务的工作区、Harness 或 intent 模板会影响所有仍绑定它的触发器**后续**自动执行；已建档/已启动的执行不受影响。保存前要提示这一点。

### 2.2 触发器页

- 列表：名称、周期摘要、时区、启停、下一次触发时间、更新时间、操作（编辑、启用/停用、删除）。列表不返回绑定的任务，也没有绑定任务数。
- 触发器详情/编辑页增加“已绑定任务”区块：每项显示预定义任务名（按 `predefinedTaskId` 用预定义任务列表联查）、绑定启停、绑定 revision、操作（启用/停用、解绑、立即执行、查看执行记录）。
- “绑定预定义任务”打开的列表来自 `API-78`；选一个或多个尚绑定的预定义任务，逐个调用 `API-83`。同一触发器内同一预定义任务重复绑定返回 400 `validation_error`（`details.field=predefinedTaskId`）。
- 绑定项只保存引用与启停：表单**不能**在绑定时覆盖工作流、Harness、工作区路径或 intent 模板。编辑任务内容必须进入预定义任务本身。
- 触发器删除：只要还有绑定就 409 `referenced`（`references[].type=predefined_task`）；UI 应先显示“请先解绑全部任务”，不是删除绑定或任务。删除触发器不会自动取消已有运行。
- 触发器周期只影响自动调度；“下一次自动触发”读触发器 `nextFireAt`。仅当触发器启用且 `nextFireAt != null` 时显示下一次；触发器的周期作用于它当前及以后所有绑定。

### 2.3 关联选择器

- 预定义任务、工作流、Harness、触发器均从现有列表选择；未知 ID 在创建/更新/绑定时返回 404 `not_found`。
- `workspacePath` 使用发起运行时已有的工作区选择器（或手输），并与所选 Harness 的 client 工作区保持一致。只做路径形状校验，**不检查目录存在性或绑定一致性**；创建成功不代表触发时一定能启动。
- 触发器/工作流/Harness 的停用状态不会阻止创建任务或绑定；不要把前端校验当后端保证。
- `trigger.type` 本期固定为 `timer`；不提供其他触发器类型选项，但模型与绑定接口不依赖 timer 的外部集成，后续类型可按扩展点接入。

## 3 API 速查

基础路径 `/api/v1`；完整 DTO 以 OpenAPI 的 `TriggerView`、`TriggerCreate`、`TriggerUpdate`、`PredefinedTaskSummary`、`PredefinedTaskView`、`PredefinedTaskCreate`、`PredefinedTaskUpdate`、`TriggerTaskView`、`TriggerTaskCreate`、`TriggerTaskExecuteRequest`、`TriggerExecutionView` 等 schema 为准。

| ID | operationId | 方法 / 路径 | If-Match | 成功结果 |
|---|---|---|---|---|
| `API-71` | `createTrigger` | `POST /triggers` | 不需要 | 201 `ResourceMutationResult` + `Location` |
| `API-72` | `listTriggers` | `GET /triggers` | 不需要 | 200 `TriggerList` |
| `API-73` | `getTrigger` | `GET /triggers/{id}` | 不需要 | 200 `TriggerView` |
| `API-74` | `updateTrigger` | `PATCH /triggers/{id}` | 必须 | 200 `ResourceMutationResult` |
| `API-75` | `setTriggerEnabled` | `PATCH /triggers/{id}/enabled` | 必须 | 200 `ResourceMutationResult` |
| `API-76` | `deleteTrigger` | `DELETE /triggers/{id}` | 必须 | 204 |
| `API-77` | `createPredefinedTask` | `POST /predefined-tasks` | 不需要 | 201 `ResourceMutationResult` + `Location` |
| `API-78` | `listPredefinedTasks` | `GET /predefined-tasks` | 不需要 | 200 `PredefinedTaskList` |
| `API-79` | `getPredefinedTask` | `GET /predefined-tasks/{id}` | 不需要 | 200 `PredefinedTaskView` |
| `API-80` | `updatePredefinedTask` | `PATCH /predefined-tasks/{id}` | 必须 | 200 `ResourceMutationResult` |
| `API-81` | `deletePredefinedTask` | `DELETE /predefined-tasks/{id}` | 必须 | 204 |
| `API-82` | `listTriggerTasks` | `GET /triggers/{id}/tasks` | 不需要 | 200 `TriggerTaskList` |
| `API-83` | `createTriggerTask` | `POST /triggers/{id}/tasks` | 不需要 | 201 `ResourceMutationResult` + `Location` |
| `API-84` | `setTriggerTaskEnabled` | `PATCH /trigger-tasks/{id}/enabled` | 必须 | 200 `ResourceMutationResult` |
| `API-85` | `deleteTriggerTask` | `DELETE /trigger-tasks/{id}` | 必须 | 204 |
| `API-86` | `executeTriggerTask` | `POST /trigger-tasks/{id}/execute` | 不需要 | 201 `{runId}` + `Location` |
| `API-87` | `listTriggerExecutions` | `GET /trigger-tasks/{id}/executions` | 不需要 | 200 `TriggerExecutionList` |

- 触发器列表查询：`enabled`；预定义任务列表查询：`workflowId`、`harnessId`；绑定列表：`limit`、`offset`；执行记录：`limit`、`offset`。布尔查询值只传 `true`/`false`，其他值 400。
- 列表统一 `{items,total,limit,offset}`；`limit` 默认 50、最大 200、`offset>=0`。触发器/预定义任务默认按更新时间倒序；绑定按创建时间升序；执行记录按 `scheduledFor` 倒序。
- 创建/更新/启停只返回 `{id,revision}`；写完用 GET 或绑定列表重新读。创建后 `Location` 指向资源详情 URL。
- 触发器、预定义任务的更新/删除，以及触发器任务绑定的启停/删除，必须带 `If-Match: "<revision>"`（如 `If-Match: "3"`）。缺少 428，格式非法 400，旧版本 409 `revision_conflict`。创建绑定、创建预定义任务、手动执行不需要。
- 更新使用 `PATCH`，只传想改的字段；至少一个字段。**更新请求不能带 `enabled`**；预定义任务、触发器启停各自端点，绑定只有 `/enabled`，没有通用 PATCH。`type` 不能更新。
- 创建时省略 `enabled` 默认 `true`（触发器、触发器任务绑定）。预定义任务没有 `enabled`。`revision` 只在相应对象的管理写入时递增；触发器自动调度推进 `nextFireAt` 不递增，修改预定义任务不递增绑定 revision。
- 所有 ID 为 UUID；响应日期时间（`createdAt`、`updatedAt`、`nextFireAt`、`scheduledFor` 等）为 ISO-8601 UTC。触发器配置里的 `date`/`time` 是触发时区本地字符串，见 §4。字段名、枚举值按 schema。
- **旧 `scheduled-tasks` 端点已移除，调用会 404；不要为新 UI 接旧接口。**

## 4 触发器表单规则

| 表单字段 | API 字段 | 规则 |
|---|---|---|
| 名称 | `name` | 1–80 字；大小写不敏感，全表唯一；重名 409 `name_conflict` |
| 类型 | `type` | 固定 `timer`；本期不提供其他选项，不出现在编辑表单；`type` + `config` 是扩展点 |
| 时区 | `config.timezone` | 有效的 IANA 时区名（如 `Asia/Shanghai`）；没有后端时区列表接口 |
| 周期 | `config.recurrence` | 结构化对象，见下表；`time` 为 `HH:mm` 24 小时制，`date` 为 `YYYY-MM-DD` |
| 初始启停 | `enabled` | 仅创建时可传，默认 `true`；编辑时走 `/triggers/{id}/enabled` |

周期类型（`weekdays` 用整数：`1=周一` … `7=周日`，不得重复、至少一个）：

| `kind` | 字段 | 说明 |
|---|---|---|
| `once` | `date`、`time` | 一次性；本地日期/时刻必须严格晚于保存时的当前时间（即使 `enabled=false`）；没有未来时刻为 400 |
| `daily` | `time` | 每天同一本地时刻 |
| `weekly` | `weekdays[]`、`time` | 每周选中的星期 |
| `biweekly` | `weekdays[]`、`time`、`anchorDate` | `anchorDate` 所在周（周一起算）为第一活跃周，之后每两周；只触发 `anchorDate` 当天及之后的所选星期 |
| `monthly` | `dayOfMonth`、`time` | 1–31；当月不存在该日（如 2 月 31 日）跳过该月，**不顺延到月末** |

- 服务端按 `config.timezone` 计算 `nextFireAt`，它是严格的未来时刻。不要在前端自行决定下一次时间或改写 `nextFireAt`。保存配置会按当前时间重算，跳过已经过去的周期。
- 修改周期时提交完整的 `config`（`timezone` + `recurrence`）；不支持只传 `recurrence.time` 等周期内部片段。
- `nextFireAt` 为 UTC ISO；展示按 `config.timezone` 格式化并显示时区。停用触发器的 `nextFireAt` 为 `null`。
- 一次性触发完成后 `enabled=false`、`nextFireAt=null`，修订号不变；API 没有独立 `completed` 字段。UI 要显示“已完成”时只能结合 `once` 与当前时间判断，否则显示“已停用，无下一次触发”。
- 启用已经过期的一次性触发器返回 409 `invalid_state`，`details.reason=no_future_occurrence`；展示“该一次性触发时间已过，不能重新启用”。
- 周期归触发器；同一触发器下的所有绑定共享该周期。预定义任务没有周期字段。

## 5 预定义任务表单规则

| 表单字段 | API 字段 | 规则 |
|---|---|---|
| 名称 | `name` | 1–80 字；大小写不敏感，全表唯一；重名 409 `name_conflict` |
| 工作流 | `workflowId` | 从现有工作流列表选 |
| Harness | `harnessId` | 从现有 Harness 列表选 |
| 工作区 | `workspacePath` | 绝对、规范化的 POSIX 路径，1–1024 字；不接受尾斜杠（根 `/` 除外）、空段、`.`/`..`；不检查目录存在性或与 Harness client 的绑定 |
| intent 模板 | `intentTemplate` | 必填、非空白，UTF-8 字节数 ≤262144（约 256 KiB）；保留原文，不要在前端渲染后回写 |

- 创建/更新不接受 `triggerId`、`enabled` 或 `autoConfirm`；写入未知字段返回 400。
- 列表不含完整 `intentTemplate`；编辑前必须 `GET /predefined-tasks/{id}` 取详情，不能从列表摘要回填模板。
- 创建/更新前，工作流和 Harness 列表可能已变化；以后端 404 `not_found`、409 `name_conflict` 为准。不要仅凭本地缓存拦截所有请求。
- 修改定义会影响所有仍绑定它的触发器之后处理的触发事实；不会改已有执行记录的快照，也不会自动启停绑定。

### 5.1 intent 宏

只识别四个大小写敏感、无空格的宏；其他 `{{...}}` 原样保留：

| 宏 | 渲染结果 |
|---|---|
| `{{date}}` | 触发时区本地日期 `YYYY-MM-DD` |
| `{{time}}` | 触发时区本地时间 `HH:mm:ss` |
| `{{datetime}}` | 带时区偏移的 ISO 时间 `YYYY-MM-DDTHH:mm:ss+08:00`（偏移随触发时区） |
| `{{workspacePath}}` | 任务的工作区路径原值 |

- 自动触发用预定触发时刻 `scheduledFor` 与触发时区快照；手动执行用 `macroTime`（省略则是服务端当前时间）与触发器当前时区。两者都是真实 intent 的渲染，不要在前端把渲染后的文本作为模板保存。
- 可在编辑区做本地预览，但提示“最终以后端渲染为准”；未知宏不要判为非法，也不要把宏替换成示例后提交。
- 不要增加 `autoConfirm` 字段或开关；intent 只来自模板和上述宏。

## 6 触发器任务绑定

**`TriggerTaskView`**：`{id, triggerId, predefinedTaskId, enabled, revision, createdAt, updatedAt}`。

- 列表 `GET /triggers/{id}/tasks` 含停用绑定；一个触发器可绑定多个预定义任务；同一预定义任务可同时被其他触发器绑定，每份绑定有独立 ID、revision 与执行记录。
- 添加：`POST /triggers/{id}/tasks`，body `{predefinedTaskId, enabled?}`；返回 201 `{id,revision}` 与 `Location`。不能带 `name`、`intentTemplate`、`workspacePath` 等覆盖字段；未知字段 400。重复绑定 400 `validation_error`，`details.field=predefinedTaskId`。
- 启停：`PATCH /trigger-tasks/{id}/enabled`，body `{enabled}`，必须带绑定的 `If-Match`。停用只停止之后为该绑定建执行记录；已经建档的执行继续启动、已经启动的运行不取消。
- 解绑：`DELETE /trigger-tasks/{id}`，必须带绑定的 `If-Match`。级联删除该绑定的自动执行记录；不删除预定义任务或触发器，不取消已启动运行。确认要说明会丢失该绑定的执行历史。
- 绑定没有名称/内容可编辑；改定义去预定义任务。没有通用 `PATCH /trigger-tasks/{id}`。
- 绑定列表只给 ID（含 `predefinedTaskId`），没有任务名；用预定义任务列表按 ID 联查。预定义任务列表可能分页，必要时分页拉全量或维护名称索引。

## 7 手动立即执行

`POST /trigger-tasks/{id}/execute`：

- 请求体可为空或 `{ "macroTime": "2026-12-24T09:00:00+08:00" }`；带 `Z` 或偏移的 RFC 3339 时间。只影响日期时间宏，**不会延迟到该时间启动**。
- 不需要 `If-Match`；不写 `trigger_execution`；绑定或触发器停用仍允许。成功 201 `{runId}`，`Location: /api/v1/runs/{runId}`。
- 成功后跳到/给出“打开运行”入口，使用现有运行详情页看状态与结果；提示“本次手动执行不会出现在执行记录中”。不要把它伪造成自动记录。
- 失败沿用 `run.start` 的错误；展示后端 message，不要写失败执行记录。
- 按钮叫“立即执行”，确认框明确：创建一次运行、进入现有运行队列、人工节点按现有规则等待、手动执行不计入执行历史。

## 8 自动执行记录与结果

`GET /trigger-tasks/{id}/executions?limit=50&offset=0` 返回该绑定的 `TriggerExecutionList`。每条为 `TriggerExecutionView`：

`{id, triggerTaskId, triggerId, predefinedTaskId, scheduledFor, state, attempts, runId, error, createdAt, startedAt}`。

| `state` | 建议展示 | 含义 |
|---|---|---|
| `pending` | 待启动 | 已建档，等待启动（正常短暂状态） |
| `starting` | 启动中 | 已抢占启动，`attempts` 为 1 或 2 |
| `started` | 已启动 | 运行已创建，**不等于运行完成**；用 `runId` 打开运行 |
| `failed` | 启动失败 | 启动失败或启动结果无法确认；`error` 有 `code` / `message` |

- `started` 记录必须带可用的 `runId`；`failed` 通常 `runId=null`。`error.code=start_unknown` 是“启动结果无法确认”，不要显示为“确定没有启动”，可提示“可能已创建运行，请到运行列表核对或使用手动执行兜底”。
- 启动失败展示 `attempts` 和 `error.message`，不要只显示“失败”。启动失败后没有“重试此记录”按钮；可用“立即执行”，但那是新运行，不会写回这条记录。
- `started` 对应的运行可能处于 `queued`、`running`、`waiting_confirm`、`waiting_resume` 或现有其他状态；这些状态和结果不在 `TriggerExecutionView` 中，要在运行详情读取。多条记录同时对应未完成运行是正常现象。
- `scheduledFor` 是预定触发时间，`createdAt` 是记录创建时间，`startedAt` 是运行成功创建时间；`attempts` 是启动尝试次数，不是运行次数。列表按 `scheduledFor` 倒序；没有状态过滤参数，页内筛选需明确仅筛当前页。
- 解绑会级联删除该绑定的记录；触发器和预定义任务保留。执行记录没有结果副本，没有“运行已完成”状态；最终结果看运行详情。

## 9 引用、删除与跨页面影响

- 有触发器任务绑定（**不论绑定启用或停用**）时，删除对应触发器返回 409 `referenced`，`details.references` 中的 `type=predefined_task`（任务名称/ID）。请先解绑全部任务。
- 预定义任务仍引用某个工作流或 Harness 时，删除该工作流或 Harness 返回 409，引用项 `type=predefined_task`；该任务**是否已绑定到触发器都阻止删除**。
- 预定义任务仍被任何绑定引用时，删除它返回 409，引用项 `type=trigger`；停用绑定也算引用。先解绑全部触发器。
- 删除触发器绑定：级联删该绑定的触发执行记录，不删除预定义任务，不取消已启动运行。
- 删除触发器：必须先解除全部绑定；触发事实随触发器删除，已启动的运行保留。删除触发器不会删除预定义任务。
- 现有 `GET /harnesses/{id}/references` 仍是定义侧引用（例如工具），**不是**删除保护全量；没有新增的触发器/工作流/预定义任务反查引用端点。任务列表过滤只能作提示；以后端删除冲突为准。
- 错误处理中的引用标签要支持 `predefined_task` 与 `trigger`；`trigger` 类型只出现于删除预定义任务时，可用于展示/跳到触发器。不要因未知类型把引用列表渲染为空。
- 删除确认文案：删除预定义任务不会删除触发器或取消运行（如仍绑定则会被阻止）；删除触发器绑定会丢失该绑定的执行历史；删除触发器或预定义任务都不取消已启动运行。

## 10 错误、并发与刷新

| 状态 / code | 常见原因 | UI 处理 |
|---|---|---|
| 400 `validation_error` | 周期、时区、日期、路径、模板、未知字段、非法查询、重复绑定、未知绑定覆盖字段 | 按 `details.field` / `details.reason`（或 `details.issues`）标字段；保留用户输入 |
| 404 `not_found` | 触发器、预定义任务、绑定、工作流、Harness 不存在或已删除；旧 `scheduled-tasks` 路径 | 刷新/回列表；不要把旧表单继续提交 |
| 409 `name_conflict` | 触发器或预定义任务名称已存在（大小写不敏感） | 标名称字段并保留输入 |
| 409 `revision_conflict` | `If-Match` 过旧 | 用 `details.currentRevision` 提示；重新 GET 最新详情后确认保存 |
| 409 `referenced` | 删除被引用 | 展示 `details.references`；先解绑/改引用 |
| 409 `invalid_state` | 启用过期的一次性触发器，`details.reason=no_future_occurrence` | 显示“该一次性触发时间已过，不能重新启用”；不自动重试 |
| 428 `precondition_required` | 缺少 `If-Match` | 实现错误，修请求；不要显示为业务错误 |
| 400 + `details.field=If-Match` | 版本号格式不对 | 检查是否带双引号（如 `"3"`） |
| `run.start` 的 4xx/409 | 手动执行时运行启动失败 | 展示后端 message；不写执行记录 |

- 写入成功后清空缓存重新 GET；不要用列表里的旧 revision 继续写。自动调度推进不涨 revision，所以旧 revision 不会仅因为到点触发而失效。修改预定义任务只改它的 revision，不改绑定 revision。
- 列表默认排序不要在前端重排。分页 `limit` 最大 200；任务列表 `total` 可用于分页。
- 执行记录没有 SSE；打开详情或用户点刷新时重载；存在 `pending`/`starting` 时短期轮询，之后停止。不要用本地时钟推断 1 秒内一定出现记录。
- 只有创建和手动执行不要求 `If-Match`；`GET` 也无需该头，但写操作不要漏带。**触发器任务绑定启停/解绑使用绑定自己的 revision，不是触发器的 revision**。
- 统一 HTTP 客户端透传 `If-Match`、`Location`，保留错误 `details`；BFF 如存在也要透传。
- 触发器类型扩展点为 `type` + `config`；当前只实现 `timer`。本期不要把 timer-specific 字段放进预定义任务或绑定；后续类型扩展不应改变绑定/预定义任务 API。

## 11 UI 验收清单

1. 预定义任务可独立创建、查询、更新、删除；没有触发器选择、启停开关或 `enabled` 字段；同一任务可成功绑定到两个不同触发器。
2. 触发器内可选预定义任务并建立多个绑定；绑定项不提供工作流/Harness/工作区/intent 覆盖；重复绑定 400、未知任务/触发器 404。
3. 绑定独立启停与 `If-Match`；停用不取消已启动运行；解绑前有“会删除该绑定执行历史”的确认；触发器与预定义任务在仍有绑定时不能删除。
4. 删除引用能显示 `predefined_task`、`trigger`；工作流/Harness 删除保护与既有引用页一致，不把未知 type 渲染成空。
5. 五种周期、时区、每两周锚点、月末缺日按 §4 提交；保存后显示服务端 `nextFireAt`；一次性完成后的状态与过期启用 409 有反馈。
6. 详情显示完整 intent 模板；列表不依赖模板；宏说明/预览不误导。
7. “立即执行”从绑定发起，返回 run 并可打开；绑定或触发器停用也可执行；不产生执行记录；失败不产生记录。
8. 自动执行记录可从绑定查看 `pending`/`starting`/`started`/`failed`、`attempts`、`runId`、`error`；`started` 不当作运行完成；手动执行不在此列表；执行记录不重复建档。
9. 不使用 mock 数据；实际调用 `API-71`–`API-87`；不使用旧 `scheduled-tasks` 路径。UI 侧补自己的需求/场景/组件测试，并覆盖 3 正 1 反与跨触发器复用。

## 12 不在本交接范围

- UI/BFF 实现与视觉设计；本仓库只提供接口。这里不规定 React 组件或路由命名。
- 修改 `run.start`、运行队列、人工等待、确认/续跑/取消语义。
- 自动确认开关、自动补跑、触发事实历史页、触发器级手动触发、其他触发器类型。
- 自定义任务类型、绑定字段覆盖、预定义任务侧复制运行状态或最终结果、执行记录重试/取消按钮、保留/清理策略。
- 后端搜索 `q`、任务列表按名称搜索；没有这些参数时不要用本地分页伪装成全量搜索。
- 兼容旧 `scheduled-tasks` 模型/API：本特性未通过人工验收，旧模型与迁移已直接重写。

## 13 参考

- 需求：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)
- 场景：[`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md)
- 后端验证：[`result.md`](result.md)、[`review.md`](review.md)
- 领域规格：[`CMP-trigger`](../../design/components/trigger/spec.md)、[`CMP-predefined-task`](../../design/components/predefined-task/spec.md)
