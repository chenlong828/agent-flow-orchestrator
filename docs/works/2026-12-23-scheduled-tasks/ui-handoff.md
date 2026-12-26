---
layer: works
module: global
status: active
updated: 2026-12-25
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# UI 交接：定时触发器与计划任务

> 面向 `agent-flow-ui` 的“计划任务 / 触发器”管理入口。后端 `API-71`–`API-84` 已实现并通过 `SCN-0314`/`SCN-0315` 验证（`REQ-0013`，提交 `499061c`）；本仓库不改 UI 与 BFF。
>
> 契约权威：[`CMP-http-gateway`](../../design/components/http-gateway/spec.md) §4.1.3、§5.11；领域规则见 [`CMP-trigger`](../../design/components/trigger/spec.md)、[`CMP-schedule-task`](../../design/components/schedule-task/spec.md)。运行时 [`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml) 可直接生成客户端类型。
>
> 2026-12-25 在 `agent-flow-ui/docs` 未搜到“计划任务 / 定时触发”的现有需求或场景；UI 侧需要新立 REQ/SCN 与页面。下文是接口与交互交接，不是 UI 代码改动。

## 1 目标与边界

给用户两个**分开**的管理面：

- **触发器**：描述何时触发。本期只有定时器，支持一次性、每天、每周、每两周、每月。
- **计划任务**：描述触发后执行什么。固定绑定一个触发器、一个工作流、一个 Harness、一个绝对工作区路径和 intent 模板。一个触发器可绑定多个计划任务，一个任务只绑定一个触发器。

用户流程：创建触发器 → 创建计划任务并启用 → 查看“下一次触发”→ 到期后在计划任务详情查看自动执行记录 → 打开 `runId` 对应运行看真实状态与结果；必要时对单个任务“立即执行”兜底。

需要记住的后端语义：

- 自动触发固定 `autoConfirm=false`；**不要做自动确认开关**。人工节点是否等待由现有运行编排决定，计划任务侧不提供覆盖。
- 每次触发都新建 run；不检查上一轮运行是否在排队、执行或等待人工。上一轮 `waiting_confirm` / `waiting_resume` 不阻塞下一次触发。
- 服务停机期间错过的触发**不补跑**。
- 手动执行为单个任务立即启动 run；可选一个只用于宏渲染的时间；**不写计划任务执行记录**，停用状态仍可执行。
- 自动执行记录只到“运行是否创建成功”；运行状态、人工节点、最终结果仍读现有运行详情（`API-43`，`GET /api/v1/runs/{id}`）。不在计划任务侧复制结果。
- 没有自动触发事实历史页、没有按触发器查询任务数的字段，也没有计划任务搜索 `q`。

## 2 建议页面与展示

建议一级入口“计划任务”，下分两个子页；两套资源分别创建、编辑、启停、删除，不要合成一个混合表单。

### 2.1 触发器页

- 列表：名称、周期摘要、时区、启停、下一次触发时间、更新时间、操作（编辑、启用/停用、删除）。
- 新建/编辑：名称、时区、周期类型与对应字段、初始启停。
- 触发器列表只支持 `enabled` 过滤；不返回绑定任务数。若产品要展示数量，可用 `GET /scheduled-tasks?triggerId=<id>` 的结果 `total` 联查；不要把它当删除保护依据。
- 删除确认应提示“仍被计划任务引用时不能删除，停用的计划任务也算引用”。删除冲突见 §8。

### 2.2 计划任务页

- 列表：名称、绑定的触发器、工作流、Harness、工作区、任务启停、下一次自动触发、更新时间、操作（编辑、启用/停用、立即执行、查看执行、删除）。
- 列表只支持 `triggerId`、`workflowId`、`enabled` 过滤和分页。没有 `q`、没有 `sort` 参数；默认按更新时间倒序。`limit` 默认 50、最大 200。
- `ScheduledTaskSummary` 有自己的 `name`，但只有 `triggerId`/`workflowId`/`harnessId`，**不返回触发器、工作流、Harness 的名称，也没有 `nextFireAt` 或下次运行时间**。用已加载的触发器、工作流、Harness 列表按 ID 联查名称；查不到时显示 ID，不要显示未经验证的名称。
- “下一次自动触发”读触发器的 `nextFireAt`。仅当 `task.enabled && trigger.enabled` 且 `nextFireAt != null` 时才有下一次；任一方停用都应显示原因。任务停用只停止为它建新执行记录，触发器仍可能产生触发并为其他任务建记录。
- 计划任务列表没有完整 `intentTemplate`；编辑前必须 `GET /scheduled-tasks/{id}` 取详情，不能从列表摘要回填模板。
- 执行历史放在计划任务详情内，见 §7。

### 2.3 关联选择器

- `triggerId`、`workflowId`、`harnessId` 均从现有列表选择；未知 ID 在创建/更新时为 404 `not_found`。
- `workspacePath` 使用发起运行时已有的工作区选择器（或手输），并与所选 Harness 的 client 工作区保持一致。只做路径形状校验，**不检查目录存在性或绑定一致性**；创建成功不代表触发时一定能启动。
- 工作流/Harness/触发器的停用状态不会阻止创建任务；如果当前选择已知会导致运行无法启动，应在表单上给出提前提示，但不要把前端校验当作后端保证。

## 3 API 速查

基础路径 `/api/v1`；完整 DTO 以 OpenAPI 的 `TriggerView`、`TriggerCreate`、`TriggerUpdate`、`ScheduledTaskSummary`、`ScheduledTaskView`、`ScheduledTaskCreate`、`ScheduledTaskUpdate`、`ScheduledTaskExecuteRequest`、`ScheduledExecutionView` 等 schema 为准。

| ID | operationId | 方法 / 路径 | If-Match | 成功结果 |
|---|---|---|---|---|
| `API-71` | `createTrigger` | `POST /triggers` | 不需要 | 201 `ScheduleMutationResult` + `Location` |
| `API-72` | `listTriggers` | `GET /triggers` | 不需要 | 200 `TriggerList` |
| `API-73` | `getTrigger` | `GET /triggers/{id}` | 不需要 | 200 `TriggerView` |
| `API-74` | `updateTrigger` | `PATCH /triggers/{id}` | 必须 | 200 `ScheduleMutationResult` |
| `API-75` | `setTriggerEnabled` | `PATCH /triggers/{id}/enabled` | 必须 | 200 `ScheduleMutationResult` |
| `API-76` | `deleteTrigger` | `DELETE /triggers/{id}` | 必须 | 204 |
| `API-77` | `createScheduledTask` | `POST /scheduled-tasks` | 不需要 | 201 `ScheduleMutationResult` + `Location` |
| `API-78` | `listScheduledTasks` | `GET /scheduled-tasks` | 不需要 | 200 `ScheduledTaskList` |
| `API-79` | `getScheduledTask` | `GET /scheduled-tasks/{id}` | 不需要 | 200 `ScheduledTaskView` |
| `API-80` | `updateScheduledTask` | `PATCH /scheduled-tasks/{id}` | 必须 | 200 `ScheduleMutationResult` |
| `API-81` | `setScheduledTaskEnabled` | `PATCH /scheduled-tasks/{id}/enabled` | 必须 | 200 `ScheduleMutationResult` |
| `API-82` | `deleteScheduledTask` | `DELETE /scheduled-tasks/{id}` | 必须 | 204 |
| `API-83` | `executeScheduledTask` | `POST /scheduled-tasks/{id}/execute` | 不需要 | 201 `{runId}` + `Location` |
| `API-84` | `listScheduledTaskExecutions` | `GET /scheduled-tasks/{id}/executions` | 不需要 | 200 `ScheduledExecutionList` |

- 列表查询：触发器的 `enabled`；计划任务的 `triggerId`、`workflowId`、`enabled`；执行记录的 `limit`、`offset`。布尔查询值只传 `true`/`false`，其他值 400。
- 列表统一 `<Entity>List`：`{items,total,limit,offset}`；`limit` 默认 50、最大 200、`offset>=0`。触发器/计划任务默认按更新时间倒序；执行记录按 `scheduledFor` 倒序。
- 创建/更新/启停返回只有 `{id,revision}`；写完用 GET 重新读详情，不要假设响应里带完整对象。创建后 `Location` 指向资源详情 URL。
- 除创建和 `execute` 外，更新、启停、删除都必须带 `If-Match: "<revision>"`，例如 `If-Match: "3"`（必须有双引号）。缺少为 428，格式非法为 400，旧版本为 409 `revision_conflict`。
- 更新使用 `PATCH`，只传想改的字段；至少一个字段。**更新请求不能带 `enabled`**（触发器与任务都不接受；启停走 `/enabled`）；`type` 也不能更新。
- 创建时省略 `enabled` 默认 `true`。`revision` 只有在管理写入（创建之外的更新/启停）时递增；自动调度推进 `nextFireAt` 不递增修订号。
- 所有 ID 为 UUID；响应的日期时间（`createdAt`、`updatedAt`、`nextFireAt`、`scheduledFor` 等）为 ISO-8601 UTC。触发器配置里的 `date`/`time` 是触发时区本地字符串，见 §4。字段名、枚举值按 schema，不要把中文状态或不存在的字段写入请求。

## 4 触发器表单规则

| 表单字段 | API 字段 | 规则 |
|---|---|---|
| 名称 | `name` | 1–80 字；大小写不敏感，全表唯一；重名 409 `name_conflict` |
| 类型 | `type` | 固定 `timer`；本期不提供其他类型选项，不出现在编辑表单 |
| 时区 | `config.timezone` | 必须是有效的 IANA 时区名（如 `Asia/Shanghai`）。没有后端时区列表接口；用浏览器/现有 UI 的 IANA 列表，不要在用户不知情时用浏览器本地时区替代 |
| 周期 | `config.recurrence` | 结构化对象，见下表；`time` 一律 `HH:mm` 24 小时制，`date` 一律 `YYYY-MM-DD` |
| 初始启停 | `enabled` | 仅创建时可传，默认 `true`；编辑时走 `PATCH .../enabled` |

周期类型（`weekdays` 使用整数：`1=周一` … `7=周日`，不得重复）：

| `kind` | 字段 | 交互说明 |
|---|---|---|
| `once` | `date`、`time` | 一次性；本地日期/时刻必须严格晚于保存时的当前时间（即使 `enabled=false` 也校验）；没有未来时刻为 400 |
| `daily` | `time` | 每天同一本地时刻 |
| `weekly` | `weekdays[]`、`time` | 每周选中的星期；至少一个 |
| `biweekly` | `weekdays[]`、`time`、`anchorDate` | `anchorDate` 所在周（周一起算）为第一活跃周，之后每两周；只触发 `anchorDate` 当天及之后的所选星期 |
| `monthly` | `dayOfMonth`、`time` | `dayOfMonth` 1–31；当月不存在该日（例如 2 月 31 日）跳过该月，**不顺延到月末** |

- 服务端按 `config.timezone` 计算 `nextFireAt`，它是严格的未来时刻；不要在前端自行决定下一次时间或改写 `nextFireAt`。保存配置会按当前时间重算，跳过已经过去的周期。
- 修改周期时提交完整的 `config`（`timezone` + `recurrence`）；不支持只传 `recurrence.time` 等周期内部片段。
- `nextFireAt` 为 UTC ISO 字符串；展示时按 `config.timezone` 格式化，并在页面上显示时区。停用触发器的 `nextFireAt` 为 `null`，即使周期配置还有未来时刻。
- 一次性触发完成后后端会把 `enabled` 自动置为 false、`nextFireAt` 为 null，修订号不变。API 没有独立的 `completed` 字段；如果 UI 要显示“已完成”，只能结合 `recurrence.kind === "once"` 与当前时间判断，否则建议显示“已停用，无下一次触发”，不要把自动停用当作用户操作错误。
- 启用已经过期的一次性触发器返回 409 `invalid_state`，`details.reason=no_future_occurrence`；展示成“该一次性触发时间已过，不能重新启用”。
- 例：每周一至周五 09:00，上海时区：

```json
{
  "name": "工作日早晨",
  "type": "timer",
  "config": {
    "timezone": "Asia/Shanghai",
    "recurrence": { "kind": "weekly", "weekdays": [1, 2, 3, 4, 5], "time": "09:00" }
  },
  "enabled": true
}
```

## 5 计划任务表单规则

| 表单字段 | API 字段 | 规则 |
|---|---|---|
| 名称 | `name` | 1–80 字；大小写不敏感，全表唯一；重名 409 `name_conflict` |
| 触发器 | `triggerId` | 从触发器列表选；一个任务只绑定一个触发器，一个触发器可绑多个任务 |
| 工作流 | `workflowId` | 从现有工作流列表选；只存 ID |
| Harness | `harnessId` | 从现有 Harness 列表选 |
| 工作区 | `workspacePath` | 绝对、规范化的 POSIX 路径，1–1024 字；不接受尾斜杠（根 `/` 除外）、空段、`.`/`..`；不检查目录存在性或与 Harness client 的绑定 |
| intent 模板 | `intentTemplate` | 必填、非空白，UTF-8 字节数 ≤262144（约 256 KiB）；保留原文，不要在前端渲染后回写 |
| 初始启停 | `enabled` | 仅创建时可传，默认 `true`；更新走 `/enabled` |

- 任务更新 `PATCH` 可改任意上述字段，但至少一个；不能带 `enabled`。换绑触发器/工作流/Harness 仍只校验目标存在。
- 创建/更新提交前，工作流、Harness 与触发器列表可能已变化；以后端 404 `not_found` 和 409 `name_conflict` 为准。不要仅凭本地缓存拦截所有请求。
- 任务绑定的触发器可以处于停用状态；页面要能看出“自动触发暂停”。任务停用并不会解除对触发器、工作流、Harness 的引用。

### 5.1 intent 宏

只识别四个大小写敏感、无空格的宏；其他 `{{...}}` 原样保留：

| 宏 | 渲染结果 |
|---|---|
| `{{date}}` | 触发时区本地日期 `YYYY-MM-DD` |
| `{{time}}` | 触发时区本地时间 `HH:mm:ss` |
| `{{datetime}}` | 带时区偏移的 ISO 时间 `YYYY-MM-DDTHH:mm:ss+08:00`（偏移随触发时区） |
| `{{workspacePath}}` | 任务的工作区路径原值 |

- 自动触发使用预定触发时刻 `scheduledFor` 与触发时区快照；手动执行使用 `macroTime`（省略则为服务端当前时间）与触发器当前时区。两者都是真实 intent 的渲染，不要在前端把渲染后的文本当作模板保存。
- 可在模板编辑区做本地预览，但应提示“最终以后端渲染为准”；不要把未知宏判为非法，也不要把 `{{date}}` 等替换成固定示例后提交。
- 不要增加 `autoConfirm` 字段或开关；计划任务的 intent 只来自模板和上述宏。

## 6 手动立即执行

`POST /api/v1/scheduled-tasks/{id}/execute`：

- 请求体可以为空或 `{ "macroTime": "2026-12-24T09:00:00+08:00" }`；`macroTime` 是带 `Z` 或偏移的 RFC 3339 时间。只影响日期时间宏，**不会延迟到该时间启动**。
- 不需要 `If-Match`，不写 `scheduled_execution`；任务或触发器停用时仍允许。成功后 201 `{runId}`，`Location: /api/v1/runs/{runId}`。
- 成功后跳到/给出“打开运行”入口，使用现有运行详情页看真实状态与结果；同时提示“本次手动执行不会出现在执行记录中”。不要把它伪造成一条自动执行记录。
- 失败（如工作流/Harness/工作区问题）沿用 `run.start` 的错误；展示后端错误信息，不要写一条失败执行记录。
- 建议按钮叫“立即执行”，确认框明确：创建一次运行、进入现有运行队列、人工节点按运行现有规则等待、手动执行不计入执行历史。

## 7 自动执行记录与结果

`GET /api/v1/scheduled-tasks/{id}/executions?limit=50&offset=0` 返回 `ScheduledExecutionList`。每条为 `ScheduledExecutionView`：

`{id, taskId, triggerId, scheduledFor, state, attempts, runId, error, createdAt, startedAt}`。

| `state` | 建议展示 | 含义 |
|---|---|---|
| `pending` | 待启动 | 已建档，等待启动（正常短暂状态） |
| `starting` | 启动中 | 已抢占启动，`attempts` 为 1 或 2 |
| `started` | 已启动 | 运行已创建，**不等于运行完成**；用 `runId` 打开运行 |
| `failed` | 启动失败 | 启动失败或启动结果无法确认；`error` 有 `code` / `message` |

- `started` 记录必须带可用的 `runId`；`failed` 通常 `runId=null`。`error.code=start_unknown` 是“启动结果无法确认”，不要显示为“确定没有启动”，可以提示“可能已创建运行，请到运行列表核对或使用手动执行兜底”。
- 为启动失败展示 `attempts` 和 `error.message`，不要只显示“失败”。启动失败后没有“重试此记录”按钮；可让用户使用“立即执行”，但那是一条新运行，不会写回这条记录。
- `started` 对应的运行可能处于 `queued`、`running`、`waiting_confirm`、`waiting_resume` 或其他现有运行状态；这些状态和结果不在 `ScheduledExecutionView` 中，要在运行详情读取。多条记录同时对应未完成运行是正常现象，不要显示“上一轮未完成，已阻止触发”。
- `scheduledFor` 是预定触发时间，`createdAt` 是记录创建时间，`startedAt` 是运行成功创建时间；不要拿 `attempts` 当运行次数。列表按 `scheduledFor` 倒序；没有按状态过滤参数，若要筛状态在已加载的页内做，并明确只是当前页筛选。
- 任务删除会级联删除这些记录；运行不会被取消。执行记录没有结果副本，也没有运行结果的“已完成”状态；最终结果看运行详情。

## 8 引用、删除与跨页面影响

- 只要有计划任务绑定（**不论任务启用或停用**），删除对应触发器、工作流或 Harness 返回 409 `referenced`；`details` 形如：
  `{ "asset": {"type":"trigger","id":"...","name":"..."}, "references": [{"type":"scheduled_task","id":"...","name":"..."}] }`。
- 删除前不要只依赖本地列表。现有 `GET /harnesses/{id}/references` 仍是定义侧引用（例如工具），**不是**删除保护全量；没有新增的触发器/工作流引用查询端点。任务列表过滤 `triggerId`/`workflowId` 只能用于提示；最终以后端删除冲突为准。
- 删除确认文案：删除计划任务只删任务与执行记录，不取消已启动或等待中的运行；已有运行仍可在运行列表找到。删除触发器前要先解除或删除全部绑定任务；停用任务不能绕过这一限制。
- 现有错误处理如按 `ReferenceItem.type` 做标签/跳转，要新增 `scheduled_task` 类型（中文“计划任务”），最好能跳到对应任务。此类型也可能出现在工作流/Harness 删除冲突的 `references` 中；UI 不要因未知类型把引用列表渲染为空。
- 触发事实历史没有查询端点；UI 不需要展示触发事实历史。触发器删除受绑定任务限制，不能绕过任务直接删除。

## 9 错误、并发与刷新

| 状态 / code | 常见原因 | UI 处理 |
|---|---|---|
| 400 `validation_error` | 周期、时区、日期、路径、模板、未知字段、非法查询等 | 按 `details.field` / `details.reason`（或 `details.issues`/字段错误）标字段；保留用户输入 |
| 404 `not_found` | 触发器、计划任务、工作流、Harness 不存在或删除后访问 | 刷新列表/回详情；不要把旧表单继续提交 |
| 409 `name_conflict` | 触发器或计划任务名称已存在（大小写不敏感） | 标名称字段并保留输入 |
| 409 `revision_conflict` | `If-Match` 过旧 | 用 `details.currentRevision` 提示；重新 GET 最新详情后让用户确认再保存。不要静默覆盖 |
| 409 `referenced` | 删除被引用 | 展示 `details.references`；先删除/改绑计划任务 |
| 409 `invalid_state` | 启用过期的一次性触发器，`details.reason=no_future_occurrence` | 显示“该一次性触发时间已过，不能重新启用”；不要自动重试 |
| 428 `precondition_required` | 缺少 `If-Match` | 这是实现错误，修客户端请求；不要把它显示为业务错误 |
| 400 + field=`If-Match` | 版本号格式不对 | 检查是不是数字、是否带双引号（如 `"3"`） |
| `run.start` 的 4xx/409 | 手动执行时运行启动失败 | 展示后端 message；不写执行记录 |

- 写入成功后清空缓存重新 GET，不要用列表里的旧 revision 继续写。自动调度推进不涨 revision，所以旧 revision 不会仅因为到点触发而失效。
- 列表默认按更新时间倒序；不要在前端重排。分页参数 `limit` 最大 200；任务列表的 `total` 可用于分页。
- 执行记录没有 SSE 推送；可在详情打开或用户点刷新时重载，并在页面存在 `pending`/`starting` 时短期轮询，之后停止。不要根据本地时钟推断 1 秒内一定出现记录。
- 只有创建与手动执行不要求 `If-Match`；`GET` 也无需该头，但不要在写操作中漏带。
- 建议使用统一的 HTTP 客户端透传 `If-Match`、`Location`，保留错误 `details`；BFF 如存在，也要透传这些头并返回原始错误结构。

## 10 UI 验收清单

1. 触发器可创建五种周期；时区、星期编号、月末缺日、每两周锚点按本交接正确提交；保存后能看到服务端 `nextFireAt`。
2. 停用/启用、配置更新、`If-Match`；一次性完成后的无下一次触发状态、过期后重新启用的 409 `invalid_state` 均有可理解反馈。
3. 计划任务可创建、查询、更新、启停、删除；一个触发器可绑定多个任务；列表按触发器/工作流/启停过滤和分页。
4. 任务详情能看到完整 intent 模板；列表不依赖模板；宏说明与预览不误导（`{{date}}`/`{{time}}`/`{{datetime}}`/`{{workspacePath}}`）。
5. “立即执行”创建 run 并可打开；即使任务或触发器已停用也可执行；不产生自动执行记录；失败不产生记录。
6. 自动执行记录可查看 `pending`/`starting`/`started`/`failed`、`attempts`、`runId`、`error`；`started` 不被当作运行完成；可从 `runId` 打开运行详情；手动执行不在此列表。
7. 有任务引用的触发器/工作流/Harness 无法删除，能展示 `scheduled_task` 引用；删除计划任务明确不取消已有运行。
8. 不使用 mock 数据；实际调用 `API-71`–`API-84`。UI 侧补自己的需求/场景/组件测试，并覆盖 3 正 1 反（创建/成功操作、唯一与校验、删除保护、错误映射）。

## 11 不在本交接范围

- UI/BFF 实现与视觉设计；本仓库只提供接口。这里不规定 React 组件或路由命名。
- 修改 `run.start`、运行队列、人工等待、确认/续跑/取消语义。
- 自动确认开关、自动补跑、触发事实历史页、触发器级手动触发、其他触发器类型。
- 计划任务侧复制运行状态或最终结果、执行记录重试/取消按钮、保留/清理策略。
- 后端搜索 `q`、任务列表按触发器名/工作流名搜索；没有这些参数时不要用本地分页伪装成全量搜索。

## 12 参考

- 需求：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)
- 场景：[`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md)
- 后端验证：[`result.md`](result.md)、[`review.md`](review.md)
- 领域规格：[`CMP-trigger`](../../design/components/trigger/spec.md)、[`CMP-schedule-task`](../../design/components/schedule-task/spec.md)
