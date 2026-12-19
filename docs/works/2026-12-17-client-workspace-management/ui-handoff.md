---
layer: works
module: global
status: active
updated: 2026-12-19
procedure: 2026-12-17-client-workspace-management
level: P1
---

# 交接：UI 工作区入口与启动选择器

> 接收方：`agent-flow-ui` 仓库。编排侧已提供 `API-63`–`API-68`；client 已于 2026-12-19 按 [`client-workspace-files-v1`](../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md) 实现文件接口与 `workspace-files` 能力。UI 不直接访问 client 文件系统，也不直连 client；只调用编排侧 `/api/v1`。

## 1 目标

在 client（Harness 已绑定 `clientId`）的注册/管理入口下增加工作区管理：从 client 运行用户的 home 起浏览目录、读取文本、新建一级目录、登记工作区、列出/解除登记；发起运行时从已登记列表选择工作区路径。发起运行接口不变，仍是 `workspacePath`。

## 2 端点

| 用途 | 端点 |
|---|---|
| 列出工作区 | `GET /api/v1/clients/{clientId}/workspaces` → `{items: Workspace[]}` |
| 登记 | `POST /api/v1/clients/{clientId}/workspaces` `{name, path}` → 201 `Workspace` |
| 解除登记 | `DELETE /api/v1/clients/{clientId}/workspaces/{workspaceId}` → 204 |
| 浏览目录 | `GET /api/v1/clients/{clientId}/files?path=<绝对路径>`；省略 `path` 从 home 起 |
| 读文本 | `GET /api/v1/clients/{clientId}/files/content?path=<绝对路径>` |
| 新建目录 | `POST /api/v1/clients/{clientId}/directories` `{path}` → 201 `{path}` |

`clientId` 取自当前选中的 Harness 的 `clientId`；未绑定 client 的 Harness 不显示工作区入口或禁用入口。DTO 字段见 [`CMP-http-gateway`](../../design/components/http-gateway/spec.md) §5.10。

## 3 建议交互

1. 入口：放在 Harness/客户端管理下，或作为该 client 的工作区管理页；不要复用原 mock 工作区页（mock 页面不是真实数据源）。
2. 初始化：无 `path` 调 `API-66`，以响应的 `home` 作为起点，展示当前路径与一层条目；点击目录进入下一层，`..`/面包屑用已返回的绝对路径拼接。
3. 文件：`type=file` 可点击预览，调 `API-67`；`content=null` 或 `binary=true` 显示“二进制/不可预览”；`truncated=true` 显示“已截断”。
4. 新建目录：在当前位置弹出“新建目录”，提交 `{path: 当前目录 + 名称}` 到 `API-68`；成功后刷新列表；`path_exists` 等错误展示明确提示。
5. 登记：对选定目录填名称后调 `API-64`；成功后 `API-63` 刷新列表。登记不要求 client 在线，因此页面应允许 client 离线时管理已登记列表。
6. 解除登记：二次确认，提示“只解除登记，不删除 client 目录”。
7. 发起运行：在现有 `workspacePath` 输入旁提供“从已登记工作区选择”，读取 `API-63` 的 `items[].path` 填入；仍可手输绝对路径（保持兼容）。不新增 `workspaceId` 字段。
8. 权限/能力提示：client 未 poll 或未声明 `workspace-files` 时，`API-66`–`API-68` 返回 409 `client_unsupported`；页面显示“该 client 未开启工作区文件能力/尚未连接”，不要显示为空目录。登记、列表、解除登记不受该限制。

## 4 错误与边界

- `404 not_found`：client 未绑定 Harness 或工作区不存在。
- `400 validation_error`：路径非绝对/不规范化、名称为空等。
- `409 workspace_conflict`：同 client 名称或路径重复（`details.field` 区分）。
- `409 client_unsupported`：client 未连接或未声明能力（`details.reason`：`client_not_seen` / `capability_missing`）。
- `403/404/409 path_exists/415`：client 侧文件操作错误，按 `error.code` 展示。
- `502`/`504`：client 鉴权/非法响应/不可达/超时，提示重试或检查 client。
- 不提供文件写入、改名、删除、上传、下载；不删除 client 目录；不在 UI 推断目录存在性；不把目录内容缓存到 UI 长期存储。

## 5 验收

- 使用真实 `API-63`–`API-68` 数据（非 mock）：列表、进入目录、读文本、新建目录、登记、列工作区、解除登记、启动时选择 `workspacePath`。
- client 离线或无能力时，登记/列表/解除仍可用；目录操作显示明确错误态。
- 错误态覆盖：非法路径、重复名称/路径、未知 client/工作区、client 权限不足、client 无能力、client 不可达。
- 不改变现有发起运行流程和手动输入回退路径。

## 6 不在本交接范围

- 编排侧端点与表（本仓库已完成，见 [`result.md`](result.md)）。
- client 的 `/workspace/*` 实现与能力声明（见 [`client-handoff.md`](client-handoff.md)）。
- 完整文件管理、下载、搜索、git/容器布局校验、Key/看板、鉴权与多租户。
