---
layer: works
module: run
status: closed
updated: 2026-12-10
---

# 运行列表隐藏（本轮）+ 服务端分页（待 OQ-9 裁定）· UI 对接说明

> 权威契约：[`CMP-http-gateway` §4.1.1 / §5.9](../../design/components/http-gateway/spec.md)；运行时契约 `GET /openapi.yaml`。
> 本文只汇总 UI 需要知道的方法、DTO、错误与交互建议，不复制完整契约。
> 本仓库不改 UI；以下改动由 `agent-flow-ui` 项目按本文接入。

## 0 状态先行

| 能力 | 后端（本仓库） | UI（`agent-flow-ui`） |
|---|---|---|
| 运行隐藏 / 取消隐藏（`hidden`、`PATCH /runs`） | 已实现并验证 | 已按 `REQ-0036` 接入单条/批量隐藏、显示已隐藏与详情标签 |
| 服务端分页（`limit`/`offset`/`total` + 分页器） | 契约已具备（既有能力，本次补 `state` 多值） | **未实现**：`OQ-9` 未裁定，roadmap 明确「裁定前不新增分页代码」，列表仍固定 `limit=200` |
| 翻页后的 Tab 计数 | 可用 `limit=1` 请求取 `total` | **未实现**：随分页一起等待 `OQ-9` |

因此本文分两部分：

1. **隐藏**：当前已交付，UI 按 §3～§4.2 接入/核对即可。
2. **服务端分页**：本文 §4.3 只是 `OQ-9` 裁定后的候选实现说明，**不是本轮交付要求**；在裁定前 UI 不应新增分页器或改列表取数。`OQ-9` 的选项、每页条数与批次见 UI 仓库 `docs/works/2026-11-12-list-pagination-proposal/proposal.md`。

## 1 接口一览

| 用途 | 方法/路径 | 请求 | 成功 | UI 使用状态 |
|---|---|---|---|---|
| 运行列表 | `GET /api/v1/runs` | `workflowId`、可重复 `state`、`hidden`、`limit`、`offset` | `200 {items,total,limit,offset}` | 已用；分页参数未接 |
| 运行详情 | `GET /api/v1/runs/{id}` | 无 | `200 RunDetail`（含 `hidden`） | 已用 |
| 批量隐藏/取消隐藏 | `PATCH /api/v1/runs` | `{runIds: string[], hidden: boolean}` | `200 {hidden, updated}` | 已用 |

- 无登录/鉴权；`X-Actor` 可选（显示用），`X-Request-Id` 可选（回显）。
- 本服务无 CORS 配置，UI 继续通过同源 BFF/开发代理访问 `/api/v1/*`。
- 列表排序固定 `created_at desc, id desc`；`limit` 1–200（默认 50），`offset ≥ 0`。

## 2 运行列表查询

### 2.1 参数

| 参数 | 取值 | 默认 | 说明 | 当前 UI |
|---|---|---|---|---|
| `workflowId` | UUID | 不传 | 只返回该工作流（含已删除工作流的历史运行，按启动时快照 ID 命中） | 已用 |
| `state` | `created` / `running` / `waiting_confirm` / `waiting_resume` / `done` | 不传 = 全部 | **可重复**，多个值取并集；单值写法保持兼容 | 未用（仍前端分组） |
| `hidden` | `true` / `false` / `all` | `false` | `false` 只返回未隐藏；`true` 只返回已隐藏；`all` 返回两者 | 已用（「显示已隐藏」传 `all`） |
| `limit` | 1–200 | 50 | 固定 20 是分页方案的建议值，未裁定前 UI 仍取 200 | 固定 200 |
| `offset` | ≥ 0 | 0 | 页码 × 每页条数 | 未用 |

### 2.2 响应项

```json
{
  "items": [
    {
      "runId": "01a25eaf-...",
      "workflowId": "01a1...",
      "workflowName": "单一任务处理流程",
      "workflowRevision": 4,
      "harnessId": "01a1...",
      "harnessName": "local-mac-01",
      "clientId": "hundsun-demo-01",
      "instanceId": "01a1...",
      "state": "done",
      "outcome": "succeeded",
      "currentNodeId": "n2",
      "archiveState": "stored",
      "hidden": false,
      "createdAt": "2026-12-10T06:41:00.000Z",
      "startedAt": "2026-12-10T06:41:00.000Z",
      "finishedAt": "2026-12-10T06:50:33.000Z"
    }
  ],
  "total": 15,
  "limit": 200,
  "offset": 0
}
```

`hidden` 为新增字段，布尔；隐藏不改变 `state`/`outcome`/`archiveState`/节点/日志/归档。

### 2.3 curl 示例

```bash
# 默认：最近 20 条未隐藏运行（分页示例；未裁定前 UI 不这样取）
curl 'http://127.0.0.1:3101/api/v1/runs?limit=20&offset=0'

# 「进行中」Tab：created + running 取并集（分页方案使用；当前 UI 仍前端分组）
curl 'http://127.0.0.1:3101/api/v1/runs?state=created&state=running&limit=20&offset=0'

# 「显示已隐藏」：未隐藏 + 已隐藏都返回（当前 UI 已用）
curl 'http://127.0.0.1:3101/api/v1/runs?hidden=all&limit=200'
```

## 3 隐藏与取消隐藏（本轮已交付）

### 3.1 请求

```http
PATCH /api/v1/runs
Content-Type: application/json

{
  "runIds": ["01a25eaf-...", "01a25e9f-..."],
  "hidden": true
}
```

- `runIds`：1–200 个 UUID，不得重复；单条操作也走同一端点（数组长度 1）。
- `hidden: true` 只允许 `done` 运行；`hidden: false`（取消隐藏）不限制状态。
- 整批原子：任一条不存在 → `404`，任一非 `done` → `409`，两种情况都不会部分写入。
- 幂等：重复隐藏/取消隐藏返回 `200`，`updated=0`。

### 3.2 响应

```json
{ "hidden": true, "updated": 2 }
```

`updated` 是实际发生变化的行数，不是提交条数。UI 用提交条数做「已隐藏 N 条」提示即可；需要精确值用 `updated`。

### 3.3 错误

| 场景 | 状态 / `error.code` | UI 处理 |
|---|---|---|
| `runIds` 空/超 200/重复/非 UUID | `400 validation_error`，`details.field` 指向 `runIds` 或 `runIds[i]` | 阻止提交；按提示修正 |
| `hidden` 非布尔 | `400 validation_error`，`details.field=hidden` | 代码缺陷，提示并记录 |
| 含非 `done` 运行 | `409 invalid_state`，`details.reason=run_not_done` | 刷新列表，提示「运行尚未结束，不能隐藏」 |
| runId 不存在 | `404 not_found`，`details.id` 为缺失 ID | 刷新列表，提示「运行不存在或已被清理」 |
| 未知字段 | `400 validation_error` | 检查请求体 |

## 4 UI 改动说明

### 4.1 数据层（`assets/js/run/data.js`）

单条/批量隐藏已接入时，确认写方法存在：

```js
function setVisibility(runIds, hidden) {
  return request({
    method: 'PATCH',
    path: BASE + '/runs',
    body: { runIds: runIds, hidden: hidden }
  });
}
```

当前 `queryString()` 对数组会写成 `state=created,running`，后端不认。**只有在 `OQ-9` 裁定采用服务端分页、页面开始传 `state` 数组时才需要改**；本轮隐藏不依赖它：

```js
function queryString(params) {
  const search = new URLSearchParams();
  Object.keys(params || {}).forEach(function (key) {
    const value = params[key];
    if (value === undefined || value === null || value === '') return;
    if (Array.isArray(value)) {
      value.forEach(function (item) {
        if (item !== undefined && item !== null && item !== '') search.append(key, String(item));
      });
      return;
    }
    search.set(key, String(value));
  });
  const text = search.toString();
  return text ? '?' + text : '';
}
```

### 4.2 隐藏交互（本轮）

1. **单条隐藏/取消隐藏**：行操作里对 `done && !hidden` 的行显示「隐藏」；对 `hidden=true` 的行显示「取消隐藏」。非 `done` 行不显示隐藏动作。
2. **批量隐藏**：表格增加勾选列，只有 `done` 行可勾选；表格上方出现「隐藏所选（N）」按钮。勾选集合按 `runId` 保存，翻页/切 Tab/切换「显示已隐藏」时清空，避免跨页误操作。
3. **快捷批量**：可选提供「隐藏本页已结束」，把当前页 `done && !hidden` 的 runId 一次提交；不做「隐藏全部已结束」的全库操作，避免误伤未加载记录。
4. **二次确认**：弹窗说明「隐藏后默认列表不再显示；可在『显示已隐藏』中找回；不会删除运行、日志或归档」。确认后调用 `PATCH /runs`。
5. **成功后**：`toast('已隐藏 N 条')`，重新拉列表与计数；若当前页变空且 `offset>0`，回退一页（分页接入后才有意义）。
6. **显示已隐藏**：列表上方开关；开启后 `hidden=all`，所有行都显示，`hidden=true` 的行加「已隐藏」标签，并提供「取消隐藏」；开关状态写入 URL。
7. **隐藏行进入详情**：仍可点进详情；详情页可用 `hidden` 显示「已隐藏」标签，但不改变任何操作能力。
8. **409 处理**：提示「运行尚未结束，不能隐藏」，并刷新列表；不要自动重试。
9. **404 处理**：提示「运行不存在或已被清理」，刷新列表。

当前 UI 的列表取数、Tab 分组与计数仍基于一次 `limit=200` 的已加载集合；这是 `OQ-9` 的已知缺口，不是隐藏功能引入的问题。

### 4.3 服务端分页（待 `OQ-9` 裁定，不是本轮要求）

> **前置**：`OQ-9` 未裁定，UI roadmap 明确「裁定前不新增分页代码」。以下内容只在裁定选择「服务端分页 + 统一分页器」后执行；若选择前端分页或暂缓，则本节全部不适用。

裁定后建议按工作流列表的现有做法接入：

- 每页 20 条，与服务端 `limit` 一致。
- 列表请求携带 `limit/offset`、当前 Tab 的 `state` 数组、`hidden`（默认不传，显示已隐藏时传 `all`）与 `workflowId`。
- 状态：`offset`、`total`、`limit`；切 Tab / 切换 `wfId` / 切换「显示已隐藏」时 `offset=0`。
- 分页器显示「第 `offset+1`–`offset+items.length` 条 / 共 `total` 条」；首页禁用上一页，末页禁用下一页；`total <= limit` 不渲染。
- 当前页因隐藏变空且 `offset>0` 时，回退到最后一个有效页。
- 页码/offset 建议写入 URL（如 `?tab=done&page=2&hidden=1`），刷新/返回列表时保留。
- 并发请求用自增 `seq` 丢弃过期响应，避免快速翻页时旧响应覆盖新页。

Tab 计数改用并行 count 请求（每个 Tab 一个 `limit=1&offset=0`，共用 `workflowId` 与 `hidden`）：

```js
async function loadCounts() {
  const shared = {
    limit: 1,
    offset: 0,
    ...(DF.qs('wfId') ? { workflowId: DF.qs('wfId') } : {}),
    ...(state.showHidden ? { hidden: 'all' } : {})
  };
  const entries = await Promise.all(
    Object.keys(TAB_STATES).map(async function (tab) {
      const states = TAB_STATES[tab];
      const page = await runs.list(states ? { ...shared, state: states } : shared);
      return [tab, Number(page.total) || 0];
    })
  );
  state.counts = Object.fromEntries(entries);
}
```

- 「进行中」一次请求传 `state=created&state=running`，由后端取并集，不要分开请求再相加。
- 计数请求与列表请求使用同一个 `hidden` 参数，否则角标与列表不一致。
- 计数失败不阻塞列表，可隐藏角标或显示 `—`。

### 4.4 轮询与返回列表

- 列表页当前没有轮询；如果后续增加，翻页/切筛选后只轮询当前页，不重置 `offset` 或勾选集合。
- 进入详情返回列表时，分页接入后优先恢复 URL 中的 `tab/page/hidden`；未接入时保持现有行为。
- 进行中/等待中的运行仍按现有详情页 5s 轮询；列表页不做高频轮询。

## 5 验收

### 5.1 本轮隐藏（不依赖 `OQ-9`）

1. 默认列表不出现已隐藏运行；「显示已隐藏」后出现，并可取消隐藏。
2. 只显示 `done` 行的隐藏入口；批量隐藏只提交 `done` runId。
3. 含未结束运行时提示 409 且列表不变；重复隐藏/取消隐藏 `updated=0`，不报错。
4. 隐藏运行仍可按 URL 直接打开详情，节点/文件/会话/日志/归档不受影响。
5. 空态、错误态、加载态与现有页面一致；不回落 MOCK。
6. 隐藏后 Tab 计数仍基于当前已加载的 200 条，这是 `OQ-9` 已知缺口；不把该角标当全量。

### 5.2 服务端分页（`OQ-9` 裁定后）

1. `total` 与后端一致；超过 20 条可翻页，超过 200 条不再静默截断。
2. 切换 Tab/筛选回到第 1 页；上一页/下一页不重复、不丢行；越界 offset 回退到有效页。
3. Tab 角标由并行 `total` 得到，与列表同一筛选。
4. 末页、空页、计数失败降级、快速翻页竞态均有覆盖。

## 6 本仓库已实现 / 未实现

**已实现（后端）**

- 数据库 `workflow_run.hidden` 与索引；
- `GET /runs` 的 `hidden` 过滤、可重复 `state`、既有 `limit/offset/total`；
- `PATCH /runs` 批量可见性、事务原子性与幂等；
- `RunSummary` / `RunDetail` 的 `hidden` 字段；
- OpenAPI 与 Swagger（`/docs`、`/openapi.yaml`）。

**未实现（UI，等待 `OQ-9`）**

- 运行实例列表的服务端分页与统一分页器；
- 翻页后的 Tab 全量计数；
- 页码/offset 的 URL 恢复。
