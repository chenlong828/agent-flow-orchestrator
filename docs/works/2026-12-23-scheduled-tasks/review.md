---
layer: works
module: global
status: closed
updated: 2026-12-24
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# P1 评审：计划任务（定时触发器驱动工作流运行）

> 评审对象：本次实现 diff、[`design.md`](design.md)、[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md) 与 `SCN-0314`/`SCN-0315`。档位定义见 `arch-design-spec` 第 8 步。
> 人工确认记录：2026-12-23 用户逐项确认需求、组件切分与关键行为；2026-12-24 用户指令“实现这个需求”，按设计实施并完成验证。确认了名称/修订号、`API-71`–`API-84` 与“不增加 `run.start` 幂等键”等默认约定。

## 1 结论

**通过**。blocker 0；decision 8 已落实现与规格；hold 4 已写明不阻塞理由与后续去向。需求验证、全量回归、场景/规格同步、质量报告与本机 dev 服务健康检查均完成。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | 新增 `CMP-trigger` 与 `CMP-schedule-task` 两个组件；一个触发器绑定多个计划任务，一个任务只绑定一个触发器 | 单组件难以复用触发器；并入运行组件会把时间规则和执行状态机混在一起 | [`trigger/spec.md`](../../design/components/trigger/spec.md)、[`schedule-task/spec.md`](../../design/components/schedule-task/spec.md)、`REQ-0013` §4 |
| `D-02` | 触发器以持久触发事实交给计划任务组件消费；触发器不知道计划任务、工作流与运行 | 内存回调重启即丢；直接调 `run.start` 会产生跨组件耦合与无法恢复的窗口 | trigger §3、schedule-task §4；迁移 `0006`；`TC-SCH-005`、`TC-SCH-011` |
| `D-03` | 自动触发写执行记录、固定 `autoConfirm=false`；每次触发都新建 run，不检查上一轮运行状态；人工等待仍由运行编排释放执行位 | 按上一轮运行跳过会让等待人工卡住后续调度；计划任务侧自建等待/结果状态会复制运行真相 | schedule-task §4；run spec 既有规则；`TC-SCH-006`、`TC-SCH-007` |
| `D-04` | 停机错过不补；手动执行为单个任务的立即执行，可选宏时间，不写执行记录，停用也不阻止 | 自动补跑会制造大量历史 run；按错过时刻补跑、手动也记账均被用户否决 | trigger §4、schedule-task §3/§4；`TC-SCH-007`、`TC-SCH-008` |
| `D-05` | 不增加 `run.start` 幂等键；执行记录最多尝试两次，仍无法确认记 `failed(start_unknown)`；接受重复/脱链风险 | 加幂等键能关闭窗口但需改运行契约与表结构；用户选择接受风险 | schedule-task §4；风险 `R-008`；`TC-SCH-010` |
| `D-06` | 计划任务引用工作流、Harness、触发器时阻止删除；使用 `ScheduledTaskReferenceReader` 与 `scheduled_task` 引用类型；启停任务都算引用 | 只靠外键会把冲突退化成 500；让触发器直接读计划任务表违反数据所有权 | kernel §3.3；workflow/harness spec §2；trigger/schedule-task §3；`TC-SCH-003` |
| `D-07` | 触发器与计划任务用唯一名称、修订号与 `If-Match`；创建/更新/启停返回 `{id,revision}`；列表分页、模板只在详情 | 与其他管理资源一致；避免大模板塞入列表与每次写响应；需求明确不做搜索 | http-gateway §4.1.3/§5.11；`TC-SCH-002`、`TC-SCH-009` |
| `D-08` | 后台循环以组合根注入的 `onError` 上报异常；组件公开 `tick()` 供测试与恢复；查询结果只读 run，不复制结果 | 组件直接 `console` 会破坏错误边界；把循环放进组合根会扩大入口职责；复制结果会形成第二真相 | trigger §3/§6、schedule-task §3/§6；`main.ts`、`tests/helpers/app.ts` |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| 数据库与迁移 | `tests/db/schema.test.ts`：26 张业务表、6 个迁移、四张新表与唯一/外键/检查约束；`tests/components/platform/db.test.ts` 迁移跳过清单含 `0006` | 通过 |
| 周期与校验 | `tests/components/trigger/recurrence.test.ts`：五种周期、时区、月末缺日、过期一次性、非法配置 | 通过 |
| 管理场景 | `tests/components/http-gateway/schedule.test.ts`：`TC-SCH-001`～`TC-SCH-004` 与补充 `TC-SCH-009`；覆盖 CRUD、启停、错过跳过、一次性完成与过期启用、引用保护、重名、非法输入与 `If-Match` | 通过 |
| 触发执行场景 | `tests/components/http-gateway/schedule-execution.test.ts`：`TC-SCH-005`～`TC-SCH-008` 与补充 `TC-SCH-010`/`TC-SCH-011`；覆盖宏渲染、多任务、停用任务、人工等待、手动执行、结果经 run 读取、启动失败、恢复重试与重复消费 | 通过 |
| 架构与依赖 | `tests/architecture.test.ts`：`trigger` 加入领域白名单；`schedule-task` 只额外依赖 `trigger`/`run`/`workflow`/`harness`；无跨组件 store 导入、无循环、无 `console` 越界 | 通过 |
| OpenAPI 与 DTO | `tests/components/http-gateway/openapi.test.ts`、`openapi-fields.test.ts`：66 个 path、91 个 operation、132 个 schema、873 个 `$ref`；新增 5 组请求字段白名单与 `x-api-count=90` | 通过 |
| 全量回归 | `bun run check`：类型检查通过；`564 pass / 1 skip / 0 fail`（67 个文件、5942 个 expect）；`docs:check` 28 个场景索引最新 | 通过 |
| 代码健康 | `bun run quality:report`：违规 0 条、工具健康 8/8；当前 8 项 WARN 为存量/结构性指标（组件扇出 11、import 25、导出 43、函数数 30、可选字段、路由分支、表列数与可空列） | 通过（违规 0；WARN 非阻断） |
| 本机 dev 环境 | `GET /healthz` 返回 200（database=up）；`GET /openapi.yaml` 含 `x-api-count: 90`、`API-71`–`API-84`（如 `createTrigger`、`executeScheduledTask`）；`GET /api/v1/triggers` 返回 200 空列表 | 通过 |
| 范围边界 | 未改 UI/client 仓库；未改 `run.start` 契约与运行执行面；未实现其他触发器类型、自动补跑、自动确认或结果副本 | 通过 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | 启动幂等键未实现，崩溃窗口可能重复启动或留脱链 run | 用户明确选择接受风险；已记录 `R-008`，手动执行可兜底 | [`risks.md`](../../plan/risks.md) `R-008`；后续如提升可靠性再加 `run.start` 幂等键 |
| `H-02` | 触发事实与计划任务执行记录无清理/保留策略 | 需求明确不做；当前规模小，新增数据只向前 | 后续保留策略设计；组件规格 §9 |
| `H-03` | 计划任务 UI、`scheduled_task` 引用类型展示与手动执行入口 | UI 是独立项目；HTTP 契约与 OpenAPI 已完整 | `agent-flow-ui` 接入；见 `http-gateway` §4.1.3、§5.11 |
| `H-04` | 触发器类型扩展（Webhook/事件）、触发器级手动触发、结果在计划任务列表内直接展示 | 本期只要求 timer 与手动兜底；列表结果经 `runId` 读取即可 | 后续按 `REQ` 另立设计 |

## 6 合并/发布结论

本次为功能实现，按 `arch-design-spec` 四档裁决：blocker 0，decision 8 均有落点，hold 4 已转出；可合并。
