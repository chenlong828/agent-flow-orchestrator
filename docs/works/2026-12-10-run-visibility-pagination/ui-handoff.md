---
layer: works
module: run
status: closed
updated: 2026-12-10
---

# 运行列表隐藏 + 分页 · UI 对接说明

> 权威契约：[`CMP-http-gateway` §4.1.1 / §5.9](../../design/components/http-gateway/spec.md)；运行时契约 `GET /openapi.yaml`。
> 本文只汇总 UI 需要知道的方法、DTO、错误与交互建议，不复制完整契约。
> 本仓库不改 UI；以下改动由 `agent-flow-ui` 项目按本文接入。

## 1 接口一览

| 用途 | 方法/路径 | 请求 | 成功 |
|---|---|---|---|
| 运行列表 | `GET /api/v1/runs` | `workflowId`、可重复 `state`、`hidden`、`limit`、`offset` | `200 {items,total,limit,offset}` |
| 运行详情 | `GET /api/v1/runs/{id}` | 无 | `200 RunDetail`（含 `hidden`） |
| 批量隐藏/取消隐藏 | `PATCH /api/v1/runs` | `{runIds: string[], hidden: boolean}` | `200 {hidden, updated}` |

- 无登录/鉴权；`X-Actor` 可选（显示用），`X-Request-Id` 可选（回显）。
- 本服务无 CORS 配置，UI 继续通过同源 BFF/开发代理访问 `/api/v1/*`。
- 列表排序固定 `created_at desc, id desc`；`limit` 1–200（默认 50），`offset ≥ 0`。

## 2 运行列表查询

### 2.1 参数

| 参数 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `workflowId` | UUID | 不传 | 只返回该工作流（含已删除工作流的历史运行，按启动时快照 ID 命中） |
| `state` | `created` / `running` / `waiting_confirm` / `waiting_resume` / `done` | 不传 = 全部 | **可重复**，多个值取并集；单值写法保持兼容 |
| `hidden` | `true` / `false` / `all` | `false` | `false` 只返回未隐藏；`true` 只返回已隐藏；`all` 返回两者 |
| `limit` | 1–200 | 50 | 建议 UI 固定 20，与工作流列表一致 |
| `offset` | ≥ 0 | 0 | 页码 × 每页条数 |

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
  "limit": 20,
  "offset": 0
}
```

`hidden` 为新增字段，布尔；隐藏不改变 `state`/`outcome`/`archiveState`/节点/日志/归档。

### 2.3 curl 示例

```bash
# 默认：最近 20 条未隐藏运行
curl 'http://127.0.0.1:3101/api/v1/runs?limit=20&offset=0'

# 「进行中」Tab：created + running 取并集
curl 'http://127.0.0.1:3101/api/v1/runs?state=created&state=running&limit=20&offset=0'

# 「显示已隐藏」：未隐藏 + 已隐藏都返回
curl 'http://127.0.0.1:3101/api/v1/runs?hidden=all&limit=20&offset=0'

# 只看已隐藏
curl 'http://127.0.0.1:3101/api/v1/runs?hidden=true&limit=20&offset=0'
```

## 3 隐藏与取消隐藏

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

## 4 UI 改动建议

### 4.1 数据层（`assets/js/run/data.js`）

当前 `queryString()` 对数组会写成 `state=created,running`，后端不认。需要改成重复键：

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

新增写方法：

```js
function setVisibility(runIds, hidden) {
  return request({
    method: 'PATCH',
    path: BASE + '/runs',
    body: { runIds: runIds, hidden: hidden }
  });
}
```

### 4.2 列表页状态

参考工作流列表的 `limit/offset/total` 做法，把运行列表从「一次拉 200 条再前端过滤」改成「服务端筛选 + 分页」：

```js
const PAGE_SIZE = 20;
const TAB_STATES = {
  全部: undefined,
  进行中: ['created', 'running'],
  等待人工确认: ['waiting_confirm'],
  等待继续: ['waiting_resume'],
  已结束: ['done']
};

const state = {
  runs: [],
  total: 0,
  offset: 0,
  limit: PAGE_SIZE,
  tab: currentTab(),       // 来自 URL ?tab=
  showHidden: false,       // 「显示已隐藏」开关
  counts: {},              // 各 Tab 的 total
  loading: false,
  error: null,
  seq: 0
};
```

列表请求：

```js
function listQuery() {
  return {
    limit: state.limit,
    offset: state.offset,
    ...(DF.qs('wfId') ? { workflowId: DF.qs('wfId') } : {}),
    ...(TAB_STATES[state.tab] ? { state: TAB_STATES[state.tab] } : {}),
    hidden: state.showHidden ? 'all' : undefined
  };
}

async function load(resetOffset) {
  if (resetOffset) state.offset = 0;
  const seq = ++state.seq;
  state.loading = true;
  render();
  try {
    const page = await runs.list(listQuery());
    if (seq !== state.seq) return;       // 丢弃过期响应
    state.runs = page.items || [];
    state.total = Number(page.total) || 0;
    state.limit = Number(page.limit) || PAGE_SIZE;
    state.offset = Number(page.offset) || 0;
    state.error = null;
  } catch (err) {
    if (seq !== state.seq) return;
    state.error = err;
  } finally {
    if (seq === state.seq) { state.loading = false; render(); }
  }
}
```

触发 `load(true)` 的动作：切 Tab、切换 `wfId`、切换「显示已隐藏」、重试、批量操作后。
触发 `load(false)` 的动作：上一页/下一页。

### 4.3 分页器

- 每页 20 条，与服务端 `limit` 保持一致。
- 显示「第 `offset+1`–`offset+items.length` 条 / 共 `total` 条」。
- `offset <= 0` 禁用上一页；`offset + limit >= total` 禁用下一页。
- `total <= limit` 时可不渲染分页器。
- 页码/offset 建议写入 URL（如 `?tab=done&page=2&hidden=1`），刷新/返回列表时保留；不写入也可先做内存态，但返回列表会回到第 1 页。
- 当前页被隐藏/取消隐藏后为空且 `offset > 0`：自动回退到最后一个有效页（`offset = max(0, offset - limit)`）再刷新。
- 空态区分：「还没有运行记录」与「当前筛选/状态没有记录」；错误态保留重试，不回落 MOCK。

### 4.4 Tab 计数（并行 count）

分页后不能再用已加载的 20 条计算 Tab 角标。用 5 个 `limit=1` 请求并行取 `total`，与本页数据请求同时发：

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

- `全部` 的计数就是 `state.counts['全部']`，与当前页的 `page.total` 在同一筛选下应一致。
- 「进行中」一次请求传 `state=created&state=running`，不要分别请求再相加（两个状态可能重叠语义，后端按并集处理）。
- 切换「显示已隐藏」时，计数请求也要带上相同的 `hidden` 参数；否则角标与列表不一致。
- 计数失败不应阻塞列表；可隐藏角标或显示 `—`，列表照常可用。

### 4.5 隐藏交互

建议最小交互集：

1. **单条隐藏/取消隐藏**：行操作里对 `done` 且 `hidden=false` 的行显示「隐藏」；对 `hidden=true` 的行显示「取消隐藏」。非 `done` 行不显示隐藏动作。
2. **批量隐藏**：表格增加勾选列，只有 `done` 行可勾选；页头或表格上方出现「隐藏所选（N）」按钮。勾选集合按 `runId` 保存，翻页/切 Tab/切换「显示已隐藏」时清空，避免跨页误操作。
3. **快捷批量**：可选提供「隐藏本页已结束」，把当前页 `done && !hidden` 的 runId 一次提交；不做「隐藏全部已结束」的全库操作，避免误伤未加载记录。
4. **二次确认**：弹窗说明「隐藏后默认列表不再显示；可在『显示已隐藏』中找回；不会删除运行、日志或归档」。确认后调用 `PATCH /runs`。
5. **成功后**：`toast('已隐藏 N 条')`，重新拉当前页与计数；若当前页变空且 `offset>0`，回退一页。
6. **显示已隐藏**：列表上方开关；开启后 `hidden=all`，所有行都显示，`hidden=true` 的行加「已隐藏」标签（与归档标签并列），并提供「取消隐藏」。
7. **隐藏行进入详情**：仍可点进详情；详情页可用 `hidden` 显示「已隐藏」标签，但不改变任何操作能力。
8. **409 处理**：提示「运行尚未结束，不能隐藏」，并刷新列表；不要自动重试。
9. **404 处理**：提示「运行不存在或已被清理」，刷新列表。

### 4.6 轮询与翻页

- 列表页当前没有轮询；如果有，翻页/切换筛选后只轮询当前页，不要重置 `offset` 或勾选集合。
- 进入详情返回列表时，优先恢复 URL 中的 `tab/page/hidden`；恢复失败时回落到第 1 页并提示。
- 进行中/等待中的运行仍按现有详情页 5s 轮询；列表页不做高频轮询。

## 5 兼容与验收

- **向后兼容**：不传 `hidden` 时只返回未隐藏运行；未隐藏任何记录时，列表与现在完全一致。新增字段 `hidden` 只增不改。
- **验收点**：
  1. 默认列表不出现已隐藏运行；「显示已隐藏」后出现，并可取消隐藏。
  2. Tab 角标与 `total` 一致；切换 Tab/筛选回到第 1 页；上一页/下一页可用且不重复/不丢行。
  3. 超过 20 条时能翻到全部记录；超过 200 条不再静默截断（分页覆盖全量）。
  4. 批量隐藏只对 `done` 生效；含未结束运行时提示 409 且列表不变。
  5. 隐藏运行仍可按 URL 直接打开详情，节点/文件/会话/日志/归档不受影响。
  6. 空态、错误态、加载态与现有页面一致；不回落 MOCK。

## 6 本仓库已实现、UI 无需再做的部分

- 数据库 `workflow_run.hidden` 与索引；
- `GET /runs` 的 `hidden` 过滤、可重复 `state`、分页 `total`；
- `PATCH /runs` 批量可见性、事务原子性与幂等；
- `RunSummary` / `RunDetail` 的 `hidden` 字段；
- OpenAPI 与 Swagger（`/docs`、`/openapi.yaml`）。
