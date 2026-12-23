---
layer: works
module: global
status: active
updated: 2026-12-23
procedure: 2026-12-23-run-list-queue-order
level: P2
---

# UI 交接：运行队列排序列表与终止

> 面向 `agent-flow-ui` 的「工作区运行队列」页。后端 `API-44` 已扩展；本仓库不改 UI。原 UI 工序 [`2026-12-23-workspace-run-queue`](../../../../agent-flow-ui/docs/works/2026-12-23-workspace-run-queue/proposal.md) 只列 `queued` 且不展示队列顺序；本次按用户 2026-12-23 的确认，改为 **running + queued、真实执行顺序**，排序列表中的目标可取消。

## 1 请求

```http
GET /api/v1/runs
  ?state=running
  &state=queued
  &clientId=<clientId>
  &workspacePath=<absolutePath>
  &sort=queue
  &limit=200
```

- `clientId`、`workspacePath` 均为必传（用于 `sort=queue` 的工作区限定）；`workspacePath` 按启动规则规范化，尾斜杠等价。
- `state` 必须非空且只能包含 `running` / `queued`；本页传两个值即得到 `running + queued`。
- 不传 `sort` 时后端仍按 `created_at desc`；本页必须传 `sort=queue` 才能得到真实执行顺序。
- 响应仍是既有 `Page<RunSummary>`；没有新增 `queuePosition` 或 `workspacePath` 字段。`items` 的顺序就是展示顺序；分页时位置可用 `offset + index + 1` 计算。

## 2 返回顺序

`items` 按以下顺序排列：

1. 当前工作区的 `running` 运行（最多一条）置顶；
2. 其余 `queued` 运行按真实调度顺序：已答复 → 当前运行延续 → 就绪 FIFO。

- 这个顺序会随人工答复、节点结算和取消而变化；继续使用页面现有 5 秒节奏轮询即可，不要在前端自行排序或重排。
- 没有 `running` 时，列表第一项就是最先恢复的 `queued` 运行。
- 只展示当前工作区的 `running + queued`；`waiting_confirm` / `waiting_resume` / `done` 不在本页。

## 3 展示建议

- `running` 行建议单独置顶或标注「正在执行」，它代表当前占用工作区执行位的运行。
- 其后的 `queued` 行显示「排队中」和顺序；若产品要显示数字，可按后端返回顺序编号（建议把 running 单独标为「正在执行」，queued 从 1 开始编号；或整个列表统一按 positions 编号，由 UI 决定，但不要用其他字段重排）。
- 没有 `queuePosition` 字段，不显示预计等待时间。
- 结束或取消后列表自动刷新；轮询中仍存在的运行保留勾选。
- 运行中目标与排队目标都可以终止；`running` 终止的是整个运行（当前节点会收到取消），`queued` 终止后直接结束，不会影响同工作区其他运行。

## 4 取消

沿用现有接口，不新增取消接口：

```http
POST /api/v1/runs/{runId}/cancel
```

- 单条终止：目标行或详情页调用；成功后从本页消失（或变为已结束），其他行顺序保持。
- 批量终止：对勾选的每条运行逐条调用；成功/失败分别计数，失败项保留勾选并提示；不要把失败项伪造成已取消。
- 取消 queued 运行：立即 `done/cancelled`，无在跑任务；不影响当前 running 运行。
- 取消 running 运行：当前节点任务被请求取消，运行进入 `done/cancelled`；工作区随后选择下一运行，目标行应离开 running 位置。
- 取消等待人工的运行仍走同一接口；本页列表不包含它们，但可从详情/全局列表终止。
- 取消确认文案应明确：**只影响目标运行，不影响同工作区其他运行**。

## 5 UI 侧需要同步的文档与交互

1. `agent-flow-ui` 的 `REQ-0045` / `SCN-0031` 当前写着「不展示队列位置/顺序」、列表只显示 `queued`；需要改为本次确认的 `running + queued`、真实执行顺序、可按顺序展示和取消。UI 需求/场景由 UI 仓库维护，本仓库不修改。
2. 队列页请求改为上文的 `state=running&state=queued&...&sort=queue`，不能再只请求 `state=queued`。
3. 页面的取消行为保留单条 + 批量；勾选与失败处理可按现有 UI 交互实现。
4. 列表继续按 5 秒节奏刷新；离开队列的运行消失，仍存在的运行保留勾选；切换工作区清空选择并忽略旧请求返回。
5. 如果产品决定只允许批量取消 `queued`、不允许批量选择 `running`，这是 UI 交互取舍；后端对两者都支持，但本页展示范围为 running+queued。

## 6 后端验证

- `TC-RUN-050`～`TC-RUN-053` 覆盖过滤、真实顺序、取消隔离与非法参数；`bun run check`、`quality:report`、`docs:check` 通过。
- 本页可在本地 dev `http://127.0.0.1:3101` 验证；`/openapi.yaml` 已包含 `clientId`、`workspacePath`、`sort` 参数。
- 示例：`curl 'http://127.0.0.1:3101/api/v1/runs?state=running&state=queued&clientId=<client>&workspacePath=%2Fwork%2Fproject&sort=queue&limit=200'`。
