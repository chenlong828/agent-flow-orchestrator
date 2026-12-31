---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-31
flow: FLOW-RUN-001
scenario: SCN-0307
domain: 工作流编排
valueStream: 工作流运行
title: 运行初始资料（图片与通用附件）
entries:
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-scheduler
    path: src/components/scheduler/service.ts
    symbol: createScheduler
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.4 prompt 组成
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1 业务端点
  - path: docs/design/components/scheduler/spec.md
    heading: 3 公共契约
  - path: docs/design/contracts/executor-http-v3.md
    heading: 4.6 `EXE-06` 列出初始资料
tests:
  - role: R1
    id: TC-RUN-021
  - role: R2
    id: TC-RUN-026
  - role: R3
    id: TC-RUN-092
  - role: N1
    id: TC-RUN-090
externalRefs: []
---

# 运行初始资料（图片与通用附件）

## 1 场景与价值

研发人员在发起运行时，除了输入文字诉求，还可以粘贴/拖放/选择图片与通用附件（md、zip 及其他文件）。初始资料先在产品面逐项暂存，启动时绑定到本次 run；client 取到任务后把初始资料写入 `<task-space>/inputs/`，各节点模型按图片 `read_image` 或附件路径读取，运行详情也能看到图片缩略图与附件只读文件项。

结果：初始资料与文字诉求一起进入同一个 run，不因 prompt 大小限制或服务端无法访问工作区而丢失；旧 client 纯图片兼容、含非图片附件时在启动前被能力校验拒绝，不会静默丢附件或触发协议错误。

## 2 入口

- HTTP：`POST /api/v1/run-inputs`（`API-57`）、`DELETE /api/v1/run-inputs/{inputId}`（`API-58`）、`POST /api/v1/workflows/{id}/runs`（`API-42`，带 `inputs`）。
- 读：`GET /api/v1/runs/{id}/inputs`（`API-55`）、`/content`（`API-56`）。
- 执行面：`GET /api/v1/executor/runs/{runId}/inputs`（`EXE-06`）、`/inputs/{inputId}`（`EXE-07`）；client poll 带 `X-Executor-Capabilities: run-inputs,run-input-attachments`（新 client 固定前缀，再按观测能力追加；纯图片旧 client 只带 `run-inputs` 仍兼容）。

## 3 运行序

流程定义：`FLOW-RUN-001`。

1. UI 粘贴/拖放/选择图片与通用附件，逐项调 `API-57`；服务端按「图片魔数优先；非图片按清洗后扩展名映射 md/markdown→`text/markdown`、zip→`application/zip` 且须命中 ZIP 魔数、其他/无扩展名→`application/octet-stream`」判定 7 类闭集（不信任客户端声明类型），校验空文件/单文件 ≤8 MiB/ZIP 魔数匹配，清洗文件名（路径/控制字符/非法字符/回退/长度 ≤120/Windows 保留名），写 `FileStore` 与 `run_input(state=staged)`。
2. 用户删除某张时调 `API-58`；只允许 `staged`，已绑定 409。
3. 启动调 `API-42`，`inputs` 按顺序引用 `inputId`；服务端校验数量 ≤8、ID 不重复、全部 `staged`、合计 ≤20 MiB（图片与附件共用上限），再检查目标 client 能力：`refs.length>0` 时先要求已 poll 且声明 `run-inputs`；若引用暂存行中存在至少一个非图片 `media_type`，再要求声明 `run-input-attachments`（缺失/未见 → 409 `client_unsupported`，`details={capability:"run-input-attachments", reason:"client_not_seen"|"capability_missing"}`）；纯图片只要求 `run-inputs`；不带 `inputs` 不检查；引用缺失行不触发附件能力检查，交由 `bindForStart` 返回既有 400 `validation_error`（`details.field="inputs"`）。
4. 通过后在同一事务建 run、首节点并绑定 `run_input(state=bound, position=1..N, name 去重保留扩展名如 `stem-2.ext`)`；绑定失败整体回滚，暂存行保持 `staged`。
5. `CMP-run-orchestrator` 组装 prompt：在 `[输出要求]` 后插入 `[初始资料]` 通用清单（「本次启动带 N 个初始资料（图片 I 个、附件 A 个）」+ 逐项 `- name（mediaType，size 字节）`）；图片-only 或混合含图片时保留 `read_image` 读取提示与同图只读一次；附件（含附件-only/混合）输出按绝对路径读取、不凭文件名猜测、不修改原文件；首节点追加写入 `intent.md` 的「初始资料」一节指令。
6. client 收到带 `runId` 的任务，在 `ensureTaskSpace` 后、建 session 前调 `EXE-06/07`；wire 严格解析 7 类 `mediaType`（其他/空/未知 → `protocol_error`），逐项校验 `sizeBytes`+`sha256`，原子写入 `<task-space>/inputs/<name>`（0400，保留服务端清洗后的名称/扩展名，不执行/不解压），已存在且大小相同则跳过。
7. 后续节点复用同一 task-space；运行详情/确认页通过 `API-55/56` 展示与服务端副本。

失败路径：

- 上传空文件/ZIP 魔数不匹配/接口字段错误 → 400 `validation_error`（`details.field="file"`）；单个超 8 MiB/数量/合计超限 → 413 `payload_too_large`（`run_input_file_bytes`/`run_input_count`/`run_input_bytes`），不建行、不留对象；名称不安全按清洗/回退/截断处理不抛错。
- 启动引用未知/重复/已绑定/超过上限 → 400/413，事务回滚，暂存行保持 `staged`，不建 run；引用行不存在时按 `bindForStart` 400 `validation_error`（`details.field="inputs"`）。
- 旧 client 仅声明 `run-inputs`：含非图片附件启动 → 409 `client_unsupported`（`details.capability="run-input-attachments"`，`reason=capability_missing`/`client_not_seen`），不建 run、暂存行保留 `staged`；纯图片启动仍 201 成功。同时缺失能力时 `details.capability` 固定为 `run-inputs`；未 poll 且未见过节点 → `run-inputs`/`client_not_seen`。
- 同工作区已有 `running` / 等待人工的 run → 新 run 接受并进入 `queued`，暂存行绑定到新 run；不再返回 `run_conflict`。
- client 拉取/校验/落盘失败 → 任务 `failed(asset)`（`input_fetch_failed`/`input_checksum_mismatch`/`input_path_invalid`），不建 session；未知/空/非 7 类 `mediaType` → `protocol_error` 任务失败。
- 数据库迁移未应用时 `run_input_media_type_check` 仍只允许 4 种图片；迁移 `0008_run_input_media_types.sql` 只向前放宽为 7 值并保留历史图片数据；未执行迁移的部署视为未完成升级（不在运行期静默降级）。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约、§4.4 prompt 组成、§4.15 初始资料媒体类型/映射/清洗与能力协商、§2 数据所有权。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §3.3 错误体（`client_unsupported`）、§4.1.1 运行编排端点（`API-42`/`API-55`–`API-58`）、§4.3 执行面端点、§5.9 运行编排 DTO 与错误映射。
- [`CMP-scheduler`](../../../../components/scheduler/spec.md) §3 公共契约（`capabilities`）。
- [`executor-http-v3`](../../../../contracts/executor-http-v3.md) §3 能力头（`run-input-attachments`）、§4.6/§4.7、§6 `C-18`/`C-19`/`C-22`、§11.13。
- 迁移 `db/migrations/0008_run_input_media_types.sql`（`run_input_media_type_check` 7 类闭集）；根验证用例 `WS-TC-0123`/`WS-TC-0125`（跨项目验证用例不在本仓复制）。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-021` | 图片回归：上传两张 PNG → 启动引用 → `run_input` 2 行 `bound`、prompt 含 `[初始资料]` 清单（图片计数/`read_image` 提示/写 intent.md）、产品/执行面可读、client 落盘；`TC-RUN-022` 无初始资料启动 prompt 无 `[初始资料]`；`TC-RUN-023` 暂存删除/已绑定 409/图片重名去重 `-2`；`TC-RUN-091` 附件重名去重保留扩展名且顺序不变 |
| R2 | `TC-RUN-026` | 非图片附件映射：md/markdown→`text/markdown`（保留原名/大小写）、zip 要求 ZIP 魔数（`PK\x03\x04`/`PK\x05\x06`/`PK\x07\x08`）→`application/zip`、其他/无扩展名→`application/octet-stream`；图片魔数优先且忽略客户端声明 `mediaType`；`TC-RUN-027` 空文件 400/超限 413/坏 ZIP 400 不建行；`TC-RUN-028` 名称清洗（路径/非法字符/空白/回退 `file`/`image`/≤120 保留扩展名/Windows 保留名/去重） |
| R3 | `TC-RUN-092` | 声明 `["run-inputs","run-input-attachments"]` 后混合启动（图片+md+zip）：绑定顺序与 `mediaType` 正确、`[初始资料]` 混合计数/`read_image` 与附件路径提示/`intent.md` 指令、`/content` 返回 `text/markdown` 原始字节；`TC-RUN-025` 未知/重复 inputId 400 不建 run |
| N1 | `TC-RUN-090` | 旧 client 仅声明 `run-inputs`：含非图片附件启动 409 `client_unsupported`（`details.capability="run-input-attachments"`、`capability_missing`）不建 run、暂存行保留可删；纯图片启动 201 成功；缺失引用行仍按 bind 返回 400 `validation_error`；`TC-RUN-024` 未声明 `run-inputs` 被拒 |

补充用例：`TC-RUN-027`/`028` 见上；HTTP 端点与 OpenAPI 断言在 `tests/components/http-gateway/run-inputs.test.ts`（附件混合上传/映射/清洗/内容/prompt、旧 client 409、能力顺序与缺失行不绕过 bind 400、空/ZIP/超限）与 `tests/components/http-gateway/openapi.test.ts`（7 类 `RunInputView.mediaType` 枚举与 API-56 响应内容类型）；prompt 文案单测在 `tests/components/run/prompt.test.ts`；迁移断言在 `tests/db/run-input-media-migration.test.ts`（隔离库空库 9 个迁移（含 0009_harness_proxy.sql）、约束接受 7 类/拒绝其他、存量 0001–0007 升级保留图片数据并可写附件、重复执行幂等）及 `tests/db/schema.test.ts`/`tests/components/platform/db.test.ts`/`tests/db/task-usage-migration.test.ts` 迁移计数 9。执行证据：T2 实跑 `bun test --max-concurrency=1` 677 pass / 1 skip / 0 fail（退出 0）、`tsc --noEmit` 与 `docs:check` 退出 0、迁移隔离临时 PG 通过并清理；详见 `task-spaces/20261229-130459/T2-result.md`。

## 6 覆盖边界

- 不覆盖 UI 的附件栏交互/文案/页内弹层细节（`af-ui` 独立项目，见 `af-ui` `SCN-0024`/`SCN-0041` 与 `CMP-launch-run`/`CMP-instances` 规格）；本场景覆盖编排侧 API/绑定/能力/prompt/迁移与测试引用。
- 不覆盖 client 的下载/落盘实现细节（client 仓库已实现并有单测/真实 serve 场景，执行面契约由 `EXE-06/07` 与 `SCN-0001` 约束）。
- 不覆盖真实 UI→orchestrator→client 经 `dev-worktree` 的实机联调（不触碰共享库/3100）；T8 已按跨层证据链独立复核通过（2026-12-29：隔离临时 PG 54329 应用 0001–0008、真实 HTTP 7 类上传/绑定/内容/prompt、真实 af-client wire/seedRunInputs 落盘与旧 client 409/纯图片 201；证据 `task-spaces/20261229-130459/result.md` §3/§4 与 `evidence/t8/cross-layer.log`；UI 层由 fake B1 浏览器场景覆盖）。
- 不覆盖 run 归档后的初始资料浏览（`OQ-34`）；附件在线预览/下载为范围外（根开放问题）。
- 不覆盖暂存孤儿清理策略（当前无 TTL，由 UI DELETE 或运维清理）。
