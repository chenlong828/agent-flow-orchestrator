---
layer: works
module: global
status: active
updated: 2026-12-19
procedure: 2026-12-17-client-workspace-management
level: P1
---

# 交接：client 工作区文件面（workspace-files）

> 接收方：`agent-flow-client` 仓库。本仓库（编排侧）已实现 `API-63`–`API-68`、`ClientWorkspaceFiles` 端口与适配器；client 需要提供 `/workspace/*` 入站 HTTP 接口并声明能力。文档中的客户端接口是交接草案，最终契约文本由 client 作为服务提供方维护；若实现时调整，需与编排侧同步。
> 进展（2026-12-19）：client 已按最终契约 [`client-workspace-files-v1`](../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md) 完成实现；本草案保留为原始交接。编排侧收敛与真实联调见 [`2026-12-19-workspace-files-convergence`](../2026-12-19-workspace-files-convergence/brief.md)。

## 1 目标与约束

- 让编排侧能浏览 client 运行用户可访问的任意目录、读取文本、创建一级空目录；不提供文件写入、重命名、删除、上传或下载。
- 复用现有观测面 HTTP 服务与地址发现：同一个 `X-Observability-Url` 目标、同一套 Bearer token 与 loopback 规则；不新增执行面 poll 端点，不升 `X-Executor-Protocol`。
- 能力必须显式开启：client 侧默认关闭；开启后 poll 的 `X-Executor-Capabilities` 追加 `workspace-files`。未声明时编排侧目录接口返回 `409 client_unsupported`。
- 路径是绝对 POSIX 路径；home 只是目录列表省略 `path` 时的默认起点，不设根白名单；符号链接按操作系统语义跟随。可访问范围由运行用户权限决定。
- 默认关闭的原因：访问面比 run 级文件接口更大（任意可读路径）。沿用 Bearer/loopback 与请求限额，不记录文件内容。

## 2 接口

在 client HTTP 服务 base 下新增：

| 方法 | 路径 | 请求 | 成功响应 |
|---|---|---|---|
| GET | `/workspace/files?path=<绝对路径>` | `path` 可省略；省略时返回 home 列表 | `{home, path, entries, truncated}` |
| GET | `/workspace/files/content?path=<绝对路径>` | `path` 必填 | `{path, name, sizeBytes, modifiedAt, content, encoding, binary, truncated}` |
| POST | `/workspace/directories` | JSON `{path}` | 201 `{path}` |

形态：

```json
{
  "home": "/Users/alice",
  "path": "/Users/alice/projects",
  "entries": [
    { "name": "demo", "type": "dir", "sizeBytes": null, "modifiedAt": "2026-12-19T00:00:00Z" }
  ],
  "truncated": false
}
```

```json
{
  "path": "/Users/alice/projects/demo/README.md",
  "name": "README.md",
  "sizeBytes": 1234,
  "modifiedAt": "2026-12-19T00:00:00Z",
  "content": "# Demo\n",
  "encoding": "utf-8",
  "binary": false,
  "truncated": false
}
```

- `entries[].type` 闭集 `file | dir | symlink | other`；`sizeBytes` 对非普通文件为 `null`；`modifiedAt` 为 ISO-8601。
- 列表最多 2000 条，超出 `truncated=true`；文本最多 1 MiB，超出 `truncated=true`；二进制返回 `content=null`、`encoding=null`、`binary=true`。
- `POST /workspace/directories` 只建一级空目录；不递归、不覆盖；父目录必须存在；目标已存在返回 `409 path_exists`，父目录不存在返回 `404 parent_not_found`。
- 路径需为绝对、规范化 POSIX 路径（不含 `.`/`..`、NUL/控制字符、尾斜杠）；请求过大或字段非法返回 `400 validation_error`。
- 鉴权：同观测面。非空 token 要求 `Authorization: Bearer <token>`；token 为空时由配置层限制为 loopback 监听。编排侧适配器超时为 5 秒；JSON 响应上限最终提高到 8 MiB（容纳 2000 条 / 1 MiB 原始上限的 JSON 转义体积，见收敛工序）。

## 3 错误码

| HTTP | code | 触发 |
|---|---|---|
| 400 | `validation_error` | 路径非绝对/不规范化/含控制字符、请求体非法 |
| 401 | `unauthorized` | 缺少或错误 Bearer |
| 403 | `file_permission_denied` | 运行用户无读权限 |
| 403 | `workspace_files_disabled` | 工作区文件面未开启（鉴权之后判断） |
| 404 | `file_not_found` | 目标不存在 |
| 404 | `not_found` | 未知 `/workspace/*` 子路径或 base 之外路径 |
| 405 | `method_not_allowed` | 方法不匹配 |
| 404 | `parent_not_found` | 建目录时父目录不存在 |
| 409 | `path_exists` | 建目录时目标已存在 |
| 413 | `payload_too_large` | 建目录请求体超过 8192 字节 |
| 415 | `unsupported_file` | 目标类型不支持（如把目录当文件读） |
| 5xx | `internal` | 未分类错误；不返回敏感路径详情 |

编排侧适配器保留 client 的 4xx 状态与 `code`；client 不可达/超时映射为 504，非法响应/鉴权失败映射为 502。编排侧不会把 client 的错误当成成功的空数据。

## 4 能力与配置

- 开关：client 最终契约使用 `[observability.http].workspace_files_enabled`（默认 `false`）；开启要求 `[observability.http].enabled=true`。只有观测面 HTTP 服务可用且该面开启时，poll 才发送 `workspace-files`。
- 不需要新增 `X-Observability-Url` 或第二个 URL；复用现有 base（`.../api/v1/observability`）。
- 客户端不应在未实现 `/workspace/*` 时声明该能力；方法不匹配时返回 `405 method_not_allowed`，面关闭时返回 `403 workspace_files_disabled`。

## 5 验收与测试

client 仓库至少覆盖：

1. 默认关闭时不声明能力；开启后 poll 能力头含 `workspace-files`。
2. `GET /workspace/files` 省略 `path` 返回 home；指定路径列出一层；2000 条上限与 `truncated`。
3. 文本读取与 1 MiB 截断；二进制元数据；不落盘、不记录内容。
4. 建目录成功、已存在、父目录缺失、无权限、非法路径；不递归。
5. 鉴权 401、缺 token 仅 loopback、token 为空/非空行为。
6. 任意路径可读（home 外）与符号链接按操作系统语义；不设白名单。
7. 真实联调：编排侧 `API-66`–`API-68` 能通过替身外的真实 client 完成列表/读文本/建目录；与编排侧用同一套请求/响应形状。

## 6 不在本交接范围

- 编排侧 `API-63`–`API-68`、`workspace` 表与测试（本仓库已完成，见 [`result.md`](result.md)）。
- UI 入口与选择器（见 [`ui-handoff.md`](ui-handoff.md)）。
- 文件写入/删除/重命名/上传/下载、git 或容器布局校验；这些不在本期。

## 7 相关文档

- 编排侧契约：[`CMP-client-workspace`](../../design/components/client-workspace/spec.md)、[`http-gateway`](../../design/components/http-gateway/spec.md) §4.1.2 / §5.10
- 端口：[`kernel`](../../design/components/kernel/spec.md) §3.10
- 适配器：[`CMP-observability-client`](../../design/components/observability-client/spec.md) §3
- 设计依据：[`proposal.md`](proposal.md) §7–§8、[`scenario.md`](../../design/scenarios/workflow-orchestration/client-workspace-management/client-workspace-discovery-and-registration/scenario.md)
- 既有 client 观测面契约（作为 transport/auth 参照）：[`client-observability-v1`](../../../../agent-flow-client/docs/design/contracts/client-observability-v1.md)
