---
layer: works
module: bundle
status: closed
updated: 2026-12-08
---

# 工作流整体导出/导入 · UI 对接说明

> 权威契约：[`CMP-http-gateway` §4.1/§5.6](../../design/components/http-gateway/spec.md)；运行时契约 `GET /openapi.yaml`。
> 本文只汇总 UI 需要知道的方法、DTO、错误与交互建议，不复制完整契约。

## 1 接口一览

| 用途 | 方法/路径 | 请求 | 成功 |
|---|---|---|---|
| 导出工作流整体包 | `GET /api/v1/workflows/{id}/bundle` | 无请求体；不需要 `If-Match` | `200 application/zip` |
| 导入工作流整体包 | `POST /api/v1/workflows/import-bundle` | `multipart/form-data`，字段 `file`（zip）；不需要 `If-Match` | `201` + `Location` |

两个端点都无登录/鉴权；`X-Actor` 可选（显示用），`X-Request-Id` 可选（回显）。本服务无 CORS 配置，UI 需同源或通过开发代理转发 `/api`。

## 2 导出

### 2.1 请求

```http
GET /api/v1/workflows/{workflowId}/bundle
```

`workflowId` 是 UUID。工作流不存在返回 `404 not_found`；图非法或专家缺失返回 `400 validation_error`；Skill 包缺失/损坏返回 `500 package_unavailable`。

### 2.2 响应

```http
HTTP/1.1 200 OK
Content-Type: application/zip
Content-Length: 123456
Content-Disposition: attachment; filename="workflow-<id>.zip"
Cache-Control: no-cache
X-Content-Type-Options: nosniff
```

响应体是二进制 zip。UI 直接 `response.blob()` 下载，不要按 JSON 解析；文件名可用 `Content-Disposition`，也可以自行命名为 `<工作流名称>-整体包.zip`。

### 2.3 前端示例

```js
async function exportWorkflowBundle(workflowId, workflowName) {
  const res = await fetch(`/api/v1/workflows/${workflowId}/bundle`);
  if (!res.ok) {
    const body = await res.json();
    throw body.error;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${workflowName || "workflow"}-整体包.zip`;
  link.click();
  URL.revokeObjectURL(url);
}
```

### 2.4 导出交互建议

- 按钮放在工作流详情页或列表行操作；导出期间按钮显示 loading。
- 导出失败时展示 `error.message`；`400` 可展开 `details.issues`。
- 包内包含图、节点绑定的专家与这些专家的全部 Skill；不包含运行历史、Harness、工具。

## 3 导入

### 3.1 请求

```http
POST /api/v1/workflows/import-bundle
Content-Type: multipart/form-data; boundary=...

file=<workflow-bundle.zip>
```

- 字段名固定为 `file`，一次只传一个 zip。
- 文件上限 **512 MiB**；包内专家最多 200、Skill 最多 500。
- 浏览器用 `FormData` 时**不要手动设置** `Content-Type`，让浏览器生成 boundary；手动设置 JSON 会返回 `415 unsupported_media_type`。
- 不需要 `If-Match`；导入总是新建，不更新已有工作流。

### 3.2 成功响应

`201 Created`，响应头 `Location: /api/v1/workflows/{id}`。

```json
{
  "workflow": {
    "id": "0192f0c4-7a1e-7d3b-9c2a-1f5e6d7c8b9a",
    "name": "需求评审流程",
    "type": "研发",
    "description": "",
    "nodeCount": 3,
    "stageCount": 1,
    "revision": 1,
    "createdAt": "2026-12-08T00:00:00.000Z",
    "updatedAt": "2026-12-08T00:00:00.000Z",
    "updatedBy": "tester",
    "graph": {
      "stages": [{ "id": "st1", "name": "准备" }],
      "nodes": [
        { "id": "n1", "type": "start", "name": "开始", "stageId": "st1", "expertId": "..." },
        { "id": "n2", "type": "end", "name": "结束", "stageId": "st1", "expertId": "..." }
      ],
      "edges": [{ "id": "ed1", "from": "n1", "to": "n2", "kind": "seq" }]
    }
  },
  "created": {
    "skills": [
      { "key": "s1", "id": "...", "name": "需求拆解", "slug": "requirement-breakdown" }
    ],
    "experts": [
      { "key": "e1", "id": "...", "name": "需求分析专家" }
    ]
  },
  "warnings": []
}
```

`workflow` 与 `GET /api/v1/workflows/{id}`（`API-33`）同形；`created` 是本次新建的 Skill 与专家，`key` 是包内键（UI 一般只用 `id` / 最终名称）。

### 3.3 重命名警告

目标库已有同名工作流/专家或同 `slug` 的 Skill 时，导入自动加后缀，不修改已有资产：

- 工作流/专家/展示名：`名称 (2)`、`名称 (3)`…
- Skill 系统标识：`slug-2`、`slug-3`…；slug 变化会重建 Skill 包，客户端技能目录名会跟着变。

`created` 里是**最终**名称与 slug；`warnings` 示例：

```json
{
  "code": "renamed",
  "path": "skills[0]",
  "message": "Skill 重命名为 需求拆解 (2)（requirement-breakdown-2）"
}
```

UI 应以 `created` / `workflow.name` 展示结果，并提示用户发生了重命名。

### 3.4 错误响应

错误体统一：

```json
{
  "error": {
    "code": "validation_error",
    "message": "字段 skills 不合法：分类不存在：coding",
    "details": {}
  }
}
```

| 状态 | code | 触发 | UI 处理 |
|---|---|---|---|
| `400` | `validation_error` | zip/manifest/闭包/图/Skill 包/分类非法 | 展示 `message`；有 `details.issues` 时逐条列出 |
| `404` | `not_found` | 导出时工作流不存在 | 提示资源已删除，刷新列表 |
| `409` | `name_conflict` | 后缀用尽或并发抢占 | 提示改名后重试 |
| `413` | `payload_too_large` | 超过 512 MiB、专家/Skill 数量或 Skill 包限额 | 展示 `details.limit` / `limitValue` |
| `415` | `unsupported_media_type` | 不是 multipart | 检查是否用 `FormData` 且未手动设 JSON |
| `500` | `internal` / `package_unavailable` | 导出包缺失/损坏、未知异常 | 展示通用错误，可重试或联系维护者 |
| `503` | `service_unavailable` | 数据库不可用 | 稍后重试 |

**重要：导入失败不回滚。** 如果失败发生在中途，已经创建的 Skill/专家会保留；错误体不会返回“已创建清单”。UI 应在失败后刷新工作流/专家/Skill 列表，避免显示过期数据；重复导入会继续产生带后缀的副本。

### 3.5 前端示例

```js
async function importWorkflowBundle(file) {
  if (file.size > 512 * 1024 * 1024) {
    throw new Error("整体包不能超过 512 MiB");
  }
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/v1/workflows/import-bundle", {
    method: "POST",
    body: form,
  });
  const body = await res.json();
  if (!res.ok) {
    throw body.error;
  }
  return body; // { workflow, created, warnings }
}
```

### 3.6 导入交互建议

1. 入口：工作流列表页「导入」按钮；文件选择 `accept=".zip,application/zip"`。
2. 上传前检查扩展名与大小；上传中显示进度/loading。
3. 成功后跳转到 `workflow.id` 详情；弹窗展示 `warnings`（重命名）与 `created` 数量。
4. `400` 时展示 `message`，若 `details.issues` 是数组则逐条显示；`413` 提示限额；`415` 提示客户端上传方式错误。
5. 失败后刷新列表；不要假设“没写任何数据”。

## 4 相关 DTO 速查

**`WorkflowDetail`**：`id`、`name`、`type`、`description`、`nodeCount`、`stageCount`、`revision`、`createdAt`、`updatedAt`、`updatedBy`、`graph`。

**`WorkflowGraph`**：`{stages, nodes, edges, viewport?}`；节点 `{id,type,name,stageId,expertId,layout?}`；边 `{id,from,to,kind}`；`type` 为 `start|end|agent|review|confirm|fanout`（`split` 可保存但当前运行会拒绝）。

**`warnings[]`**：`{code,path,message}`；本功能只产生 `code=renamed`。

**`created.skills[]`**：`{key,id,name,slug}`；**`created.experts[]`**：`{key,id,name}`。

## 5 Swagger / OpenAPI 是否更新

已更新，并已在运行时验证：

- Swagger UI：`http://127.0.0.1:3101/docs`；机器可读契约：`http://127.0.0.1:3101/openapi.yaml`。
- 新增 operation：`exportWorkflowBundle`（`API-59`）、`importWorkflowBundle`（`API-60`）。
- 新增 schema：`WorkflowBundleImportResult`、`WorkflowBundleCreatedSkill`、`WorkflowBundleCreatedExpert`。
- 当前契约规模：`50` 个 path、`67` 个 operation、`x-api-count=66`；文件头说明已同步为 66/67/50。
- 运行时 OpenAPI 在服务启动时读取一次；改完 `openapi.yaml` 后已 reload `3101`，`/healthz` 返回 200，`/openapi.yaml` 已含上述 operation。
- 如果 UI 项目持有 `openapi.yaml` 的副本，请重新从运行时拉取；本仓库不在 `docs/` 维护静态副本。

Swagger UI 的 `importWorkflowBundle` 支持 `Try it out` 选择文件上传；`exportWorkflowBundle` 会直接下载 zip。

## 6 不做 / 边界

- 不导入运行历史、运行产物、Harness、工具、工作区或 Key。
- 不支持单专家/单 Skill 的独立导出。
- 不覆盖、不复用已有资产；重复导入会产生副本。
- 不做增量同步、冲突合并或导入回滚。
- 导出/导入只通过上述两个端点，不通过现有 `/workflows/{id}/dsl`、`/workflows/import`（后者仍是只换图的 DSL v1 通道）。
