---
layer: works
module: global
status: closed
updated: 2026-12-22
procedure: 2026-12-21-workspace-run-scheduling
level: P1
---

# P1 评审：同工作区多运行的排队与人工等待调度

> 评审对象：本次 diff、[`design.md`](design.md)、[`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md) 与 `SCN-0312`。档位定义见 `arch-design-spec` 第 8 步。
> 人工确认记录：2026-12-21 用户确认需求并通过 `REQ-0011` 澄清；确认采用方案 A 实现；确认组件 `CMP-run` 更名为 `CMP-run-orchestrator`、规格目录改名而代码目录与公开标识符不变；历史归档不改写。评审边界是编排侧，不包含 UI 与 client 实现。

## 1 结论

**通过**。blocker 0；decision 7 已达成交付；hold 4 已写明不阻塞理由与去向。需求验证、全量回归、场景/规格同步、质量报告与本机 dev 服务健康检查均通过。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | 工作区 run 队列与执行位归 `CMP-run-orchestrator`；`CMP-scheduler` 继续只负责任务生命周期、容量与向 client 派发 | 把 run 队列塞进 scheduler 会让调度器理解工作流图与人工语义；两边各存一份优先级事实会漂移 | [`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md) §1.1/§2；[`scheduler/spec.md`](../../design/components/scheduler/spec.md) §1 不负责；`src/components/run/run-queue.ts` |
| `D-02` | 同一工作区同一时刻最多一个 `running` run（部分唯一索引），多条 run 可在 `queued`/等待人工并存；节点结算后按已答复 > 当前 run 连续 > FIFO 选择；选中节点不中途让出 | 同工作区并行节点违反现有产品约束与技能集一致性；中途抢占会产生重复/丢失结果，恢复复杂 | `run-node`/run 不变量、§4.3；`0004`/`0005`；`TC-RUN-041`/`042` |
| `D-03` | `waiting_confirm` 与 `waiting_resume` 都释放执行位；确认点答复冻结在 `run_node.pending_answer`，取得执行位后才建新 task；超时续跑在同一 task 上重开 | 继续占住执行位会让工作区在人工等待期间空转；把答复直接派发会违背「选中节点不被打断」 | run spec §4.2/§4.9；`TC-RUN-041`/`043` |
| `D-04` | `S-06` digest 门禁按 `instanceId`；带 `runId` 的任务在同实例与一切任务互斥，手工任务之间保持同 digest 并发 | client 级 digest 会把不同工作区错误串行；允许 run 任务与手工任务重叠会制造同一工作区多节点执行 | scheduler spec §4.9；`src/components/scheduler/dispatch.ts`；`TC-EXD-011`/`013` |
| `D-05` | run 取消走 `scheduler.cancelTasks([taskId])`；`cancelInstances` 保留给实例回收，client 收到的仍是实例级电平 | 实例级取消会误伤同工作区其他 run；改 client 协议超出本需求范围 | run spec §3.2/§4.6；scheduler spec §4.6；`TC-RUN-044`/`049`；`TC-EXC-006` |
| `D-06` | 提示词历史改按 `task.run_id` 隔离；迁移 `0004` 回填历史任务，迁移 `0005` 删除旧活跃 run 索引（0004 已被开发库应用，只追加不修改） | 时间窗在重叠 run 下会串数据；修改已应用迁移会被 checksum 拦截，破坏迁移纪律 | run spec §4.10；scheduler spec §3/§4.8；`0004`/`0005`；`TC-RUN-045` |
| `D-07` | 组件 ID 与规格目录改为 `CMP-run-orchestrator`/`docs/design/components/run-orchestrator`；代码目录、公开服务名与历史归档不改 | 保留 `CMP-run` 会与职责扩大不匹配；改代码目录会放大无关 diff；改历史记录会改写证据 | 用户 2026-12-21 选择；`docs/design/components/run-orchestrator/spec.md`；架构与场景引用同步 |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| 组件与依赖 | `tests/architecture.test.ts`：`CMP-run-orchestrator` 不新增对 scheduler store 的导入；调度器不反向依赖 run；工作区队列只在 run 侧 | 通过 |
| 数据与迁移 | `tests/db/schema.test.ts`：5 个迁移、`queued` 状态、`workflow_run_running_instance_key` 仅在 `state='running'` 唯一、旧 `workflow_run_active_instance_key` 已删除；`tests/components/platform/db.test.ts` 跳过清单含 `0005` | 通过 |
| 运行调度 | `tests/components/run/service.test.ts`：`TC-RUN-041`～`044` 覆盖人工等待释放、答复优先、无答复继续、超时续跑让位、取消隔离；`TC-RUN-047` 覆盖重启补结算与队列保持 | 通过 |
| HTTP 契约 | `tests/components/http-gateway/run-queue.test.ts`、`run-start.test.ts`、`run-confirm.test.ts`：`TC-RUN-046`/`048`/`049` 覆盖 `queued` 返回与过滤、不再 409、取消只影响目标；`openapi.yaml` 的 `RunState` 含 `queued` 且无 `run_conflict` | 通过 |
| 任务调度 | `tests/components/scheduler/service.test.ts`：`TC-EXD-011`～`013` 覆盖同实例 run 串行与手工任务并发、优先级、按实例 digest；`TC-EXC-006` 覆盖任务级取消；`TC-EXR-008` 覆盖 workspace 失败只结算同一 run | 通过 |
| 提示词隔离 | `tests/components/http-gateway/run-prompts.test.ts`：`TC-RUN-045` 覆盖同工作区重叠 run 的提示词互不串数据 | 通过 |
| 场景 | 新 `SCN-0312` 状态 `verified`；`SCN-0301`、`SCN-0303`、`SCN-0309`、`SCN-0201`、`SCN-0202`、`SCN-0204`、`SCN-0306`、`SCN-0307` 的启动/取消/提示词/失败/释放语义已同步；`docs:check` 24 个场景索引最新 | 通过 |
| 全量回归 | `bun run check`：类型检查通过；`530 pass / 1 skip / 0 fail`（63 个文件，5381 expect）；场景索引最新 | 通过 |
| 代码健康 | `bun run quality:report`：违规 0 条、工具健康 8/8；重构后函数长度、圈复杂度、参数数量、重复块均在阈值内 | 通过 |
| 本机 dev 环境 | 迁移 `0005` 已应用；`GET /healthz` 返回 200 且 database=up；`GET /openapi.yaml` 返回 200，`RunState` 含 `queued`、全文无 `run_conflict` | 通过 |
| 兼容与回滚 | 接口只新增状态/语义，不改执行面协议；迁移只向前保留。`0005` 删除旧活跃索引，回滚到依赖该索引的旧代码前需确保每实例单活跃 run 并重建索引（已写入 design §10） | 通过（带回滚前置） |
| 范围边界 | 未改 UI/client 仓库；未改手动任务并发语义；未实现 fan-out；未改变跨工作区迁移策略 | 通过 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | 回滚到旧的单活跃 run 代码时需人工重建 `workflow_run_active_instance_key` 并先收敛多 run 数据 | 属于发布回滚操作，不影响本次前向实现与测试 | [`design.md`](design.md) §10；发布时执行 |
| `H-02` | `fan-out` 与「带 `runId` 的任务在实例内串行」的兼容性 | `split`/`fanout` 属第二期；当前产品约束就是同一工作区一个节点任务 | `run-orchestrator/spec.md` §8 待定 |
| `H-03` | UI 与 client 对新 `queued` 状态和任务级取消的展示/消费 | UI 是独立仓库；REST/OpenAPI 与执行面契约已给出，UI 提案见 [`ui-proposal.md`](ui-proposal.md) | `agent-flow-ui`、client 项目按各自流程接入 |
| `H-04` | `cancelTasks` 仍通过实例级 `cancelInstances` 电平回到 client，client 不按任务区分 | run 任务在同实例互斥，实例级电平不会同时取消其他 run 任务；改客户端协议超范围 | [`scheduler/spec.md`](../../design/components/scheduler/spec.md) §4.6/§4.9；后续如需要另立协议 |
