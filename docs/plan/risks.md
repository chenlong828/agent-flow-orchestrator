---
layer: plan
module: global
status: current
updated: 2026-12-17
---

# 风险登记

> 只登记已确认、有触发条件与缓解动作的风险；排期与优先级仍在 `roadmap.md`。

| ID | 风险 | 触发条件 | 影响 | 缓解 / 决策 | 状态 |
|---|---|---|---|---|---|
| `R-001` | 会话日志超限后真实日志不保留 | 单节点某次尝试的日志压缩后超过 `maxSessionLogBytes`（64 MiB） | client 先传 0 行空日志再报 `failed(session_log_too_large)`，任务能结算，但该次尝试的真实会话日志永久丢失 | 2026-11-12 接受：先用 64 MiB 上限，等真实日志体积数据出现后再调阈值或改截断策略（`OQ-27`） | 接受 |
| `R-002` | 会话日志含敏感信息 | 工具输出、命令、环境变量或凭据出现在 ACP 事件里 | 日志完整透传、不脱敏，服务端只存不解析；归档目录可能落盘敏感内容 | 2026-11-12 接受：`archive.root` 与日志目录按运维规范限制访问；排障时离线解析；后续如要脱敏需单独立设计 | 接受 |
| `R-003` | 同键上传后到覆盖 | 同一 `taskId+attempt` 或同一 `runId` 重复上传 | 较晚的重传会替换较早内容，日志/归档可能与当时结算的结果不完全对应 | 2026-11-12 接受：同一 client、同一 attempt/run 内才可能发生；换来「重传无需持久化首次压缩字节」 | 接受 |
| `R-004` | start 节点未按 prompt 写 `intent.md` | 模型未遵循「把诉求写入 task-space/intent.md」的指令 | 后续节点读不到启动诉求，产出可能偏题；编排侧无法直接读 client 目录校验 | 联调 `T-RUN-09` 增加检查；后续可考虑把诉求摘要注入每个节点 prompt 作为兜底（需产品决策，不在本期） | 观察 |
| `R-005` | 执行面默认无鉴权（fail-open） | 服务暴露到非 loopback、或多人共用同一实例且未设 `EXECUTOR_AUTH=on` | 任意能连上网关的人可用任意 `clientId` 领取任务，读到 `intent.md` 全文与工作区路径 | 2026-11-12 接受（开发期）：默认 `off` + 启动告警；旁路仅限 loopback，暴露到非 loopback 前另立鉴权设计（未排期）（[`2026-11-12-executor-auth-dev-bypass.md`](../history/decisions/2026-11-12-executor-auth-dev-bypass.md)） | 接受 |
| `R-006` | 自动登记节点累积垃圾行 | 开发期反复更换 `clientId` 或拼错 `X-Client-Id` | Harness 列表变长、调度可读性下降；不产生重复的同一 `clientId` 行 | 2026-11-12 接受：不做自动回收；需要时按「未 poll 超过 N 天」另立节点回收工序 | 接受 |
| `R-007` | client 任意路径文件面暴露给无鉴权编排 API | client 开启 `workspace-files` 且编排服务被本机其他进程或非 loopback 访问 | 能调用编排 API 的进程可读取 client 运行用户可读的任意文件并创建目录；比 run 级文件面范围更大 | 2026-12-17 接受：用户选择任意可读路径；client 文件面默认关闭需显式开启、能力声明后才可用；沿用 Bearer 与 loopback；只读 + 一级建目录、不落盘、限制条目与字节数；生产暴露前必须补鉴权或收敛范围（[`proposal.md`](../works/2026-12-17-client-workspace-management/proposal.md) §8） | 接受 |
