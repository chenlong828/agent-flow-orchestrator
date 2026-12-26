---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-26
flow: FLOW-SCH-001
scenario: SCN-0314
domain: 工作流编排
valueStream: 计划任务调度
title: 定时触发器、预定义任务与触发器任务绑定管理
entries:
  - component: CMP-trigger
    path: src/components/trigger/service.ts
    symbol: createTriggerService
  - component: CMP-predefined-task
    path: src/components/predefined-task/service.ts
    symbol: createPredefinedTaskService
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
docs:
  - path: docs/design/components/trigger/spec.md
    heading: 3 公共契约
  - path: docs/design/components/predefined-task/spec.md
    heading: 3 公共契约
  - path: docs/design/components/kernel/spec.md
    heading: 3.3 引用检查端口
  - path: docs/design/components/workflow/spec.md
    heading: 2 拥有的数据
  - path: docs/design/components/harness/spec.md
    heading: 2 拥有的数据
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.3 预定义任务与触发器任务绑定端点
tests:
  - role: R1
    id: TC-SCH-001
  - role: R2
    id: TC-SCH-002
  - role: R3
    id: TC-SCH-003
  - role: N1
    id: TC-SCH-004
externalRefs: []
---

# 定时触发器、预定义任务与触发器任务绑定管理

## 1 场景与价值

研发或运维人员分别维护两类资源：触发器描述“何时触发”，预定义任务描述“触发时执行哪个工作流、在哪个 Harness/工作区、使用什么 intent 模板”。预定义任务不带触发器绑定，可被多个触发器复用；在某个触发器中选择并绑定预定义任务后，该触发器触发时才会执行这些任务。本期触发器只有定时器，周期支持一次性、每天、每周、每两周和每月；`type` + `config` 为后续触发器类型扩展点，绑定与任务定义不绑定 timer 专属字段。

结果：定时规则、可复用任务定义和“触发器任务绑定”分别管理；绑定项只保存引用与启停，不覆盖任务字段；触发器、工作流、Harness 与预定义任务的引用关系明确，不会被误删。

前置：工作流与 Harness 已存在；操作人使用现有管理面的身份约定；本需求暂无鉴权。

## 2 入口

- HTTP：`API-71`～`API-85`，覆盖触发器、预定义任务和触发器任务绑定的创建、列表、详情、更新、启停与删除。
- 领域：`CMP-trigger` 的触发器服务；`CMP-predefined-task` 的预定义任务与绑定服务；`CMP-predefined-task` 提供给组合根的引用读取。
- 引用检查：`CMP-predefined-task` 返回预定义任务引用，`CMP-kernel` 提供 `PredefinedTaskReferenceReader` 契约；组合根将其并入工作流与 Harness 的删除保护，触发器删除也直接使用该读取器。

本场景由 HTTP 契约测试与数据库结构测试覆盖；入口、规格与测试见 frontmatter。

## 3 运行序

流程定义：`FLOW-SCH-001`。

1. 创建定时触发器：校验名称、类型 `timer`、IANA 时区和结构化周期，计算下一次触发时间。一次性周期必须落在未来；每天、每周、每两周、每月按触发器时区解释本地时刻；每两周以锚定日期所在周（周一为一周起点）为起始周期；每月指定日期在当月不存在时跳过该月。
2. 查询触发器列表和详情：返回名称、类型配置、启停状态、下一次触发时间与修订号；不返回触发事实历史或绑定列表。列表按现有分页约定分页，可按启停状态过滤。
3. 更新触发器：必须带当前 `revision` 的 `If-Match`；名称或周期配置变更后按当前时间重算下一次触发时间；先前已产生的触发事实不变。缺少条件头返回 428，旧修订返回 409。
4. 启停触发器：必须带 `If-Match`。停用后不再产生新的触发事实，并清除下一次触发时间；启用时按当前时间重算，错过不再补。一次性触发器执行后不再有下一次，处于已完成状态。
5. 创建预定义任务：校验名称、工作流、Harness、绝对工作区路径和 intent 模板并保存；不接收 `triggerId` 或 `enabled`。一个预定义任务可被多个触发器复用；名称在预定义任务内唯一。
6. 查询和更新预定义任务：列表返回名称、工作流、Harness、工作区路径与修订号，不含 intent 模板；详情额外返回模板。修改定义会影响所有仍绑定它的触发器后续自动执行；更新必须带 `If-Match`。
7. 在触发器内绑定预定义任务：选择已有预定义任务并创建触发器任务绑定；一个触发器可绑定多个任务。绑定项只保存预定义任务引用、启停、修订与审计，不接受字段覆盖。同一触发器内同一预定义任务只能绑定一次；停用绑定仍算引用。
8. 查询、启停和删除触发器任务绑定：绑定列表返回引用、启停与修订号；列表含停用绑定。启停或删除必须带绑定的 `If-Match`。删除绑定级联删除该绑定的执行记录，不删除预定义任务或已启动运行。
9. 删除预定义任务：只删除任务定义；仍有触发器任务绑定时返回 409 `referenced`（引用类型 `trigger`）。删除触发器、工作流或 Harness 前也要检查引用：仍被预定义任务/绑定引用（包括停用的绑定）时返回 409 `referenced` 并列出引用，不删除。

失败路径：

- 周期、时区、名称、路径、模板或字段形状非法：400 `validation_error`，不写入。
- 一次性触发时间已过，或更新后没有未来时刻：400 `validation_error`。
- 触发器、工作流或 Harness 不存在：400 或 404，按现有错误映射，不写入。
- 预定义任务名称冲突：409 `name_conflict`；同一触发器重复绑定：400 `validation_error`（`details.field=predefinedTaskId`）。
- 请求字段覆盖（如给绑定传 `intentTemplate`）：400 `validation_error`，不写入。
- 更新或删除未带 `If-Match`、`If-Match` 格式非法：428 或 400；版本不匹配：409 `revision_conflict`，不写入。
- 删除仍被引用的触发器、工作流、Harness 或预定义任务：409 `referenced`，返回引用列表。
- 启用已过期、没有下一次触发的时间规则：409 `invalid_state`，不改变启停状态。
- 旧 `/api/v1/scheduled-tasks` 路径不再存在：404 `not_found`。

## 4 不可变引用

- 需求：[`REQ-0013`](../../../../../requirements/REQ-0013-scheduled-tasks.md)。
- 删除与引用：[`CMP-workflow`](../../../../components/workflow/spec.md) 的删除规则、[`CMP-harness`](../../../../components/harness/spec.md) 的删除规则、[`CMP-kernel`](../../../../components/kernel/spec.md) 的引用检查端口；本次新增预定义任务引用来源与 `trigger` 引用类型，工作流与 Harness 的既有删除断言不改变。
- 修订号与 `If-Match` 约定：[`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §3.2、§3.3。
- 最外层契约以组件规格与 HTTP 网关规格为准；本场景只登记运行序、引用与测试。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-SCH-001` | 按五种结构创建并查询触发器，按 IANA 时区计算下一次时间；停用清除下一次，启用跳过错过；一次性触发完成；每月缺日跳过 |
| R2 | `TC-SCH-002` | 创建预定义任务并可跨触发器复用；一个触发器绑定多个任务；详情返回 intent 模板；更新定义、绑定启停与任务名称唯一 |
| R3 | `TC-SCH-003` | 预定义任务/绑定阻止删除工作流、Harness、触发器与预定义任务；停用绑定仍算引用；解绑与删除后引用释放 |
| N1 | `TC-SCH-004` | 非法周期、时区、路径、模板、未知目标、字段覆盖、重复绑定、旧入口、重名与缺失/过期 `If-Match` 被拒绝且不写入 |

补充用例：`TC-SCH-009` 覆盖触发器名称大小写冲突、配置更新后下一次时间重算。

测试落点：`tests/components/http-gateway/predefined-task.test.ts`（`TC-SCH-001`～`TC-SCH-004`、`TC-SCH-009`）、`tests/db/schema.test.ts`（迁移 `0006_predefined_tasks.sql`）。补充用例见上表；3 正 1 反与补充断言已通过（2026-12-26）。

## 6 覆盖边界

- 不覆盖到期触发、手动执行与结果查看，见 `SCN-0315`。
- 不覆盖其他触发器类型、触发器级手动触发与按历史触发时刻补跑。
- 不覆盖 UI、搜索、批量操作、触发事实清理与保留策略。
- 不覆盖定时器触发到运行启动之间的异步消费细节；该行为属于 `SCN-0315`。
