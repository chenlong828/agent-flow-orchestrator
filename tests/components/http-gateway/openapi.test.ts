import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../..");
const SPEC_FILE = join(
  ROOT,
  "src",
  "components",
  "http-gateway",
  "openapi.yaml",
);

const text = await Bun.file(SPEC_FILE).text();
const spec = Bun.YAML.parse(text) as any;
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

type Operation = {
  path: string;
  method: string;
  operation: any;
};

const operations: Operation[] = [];
for (const [path, item] of Object.entries<any>(spec.paths)) {
  for (const method of METHODS) {
    if (item[method] !== undefined) {
      operations.push({ path, method, operation: item[method] });
    }
  }
}

describe("OpenAPI 契约结构", () => {
  test("版本、路径与 operation 数量稳定", () => {
    expect(spec.openapi).toBe("3.0.3");
    expect(Object.keys(spec.paths)).toHaveLength(72);
    expect(operations).toHaveLength(98);
    expect(spec.info["x-api-count"]).toBe(97);
    expect(spec.info.version).toBe("0.6.14");
  });

  test("operation 介绍、schema 说明与 tag 齐全", () => {
    const ids = operations.map(({ operation }) => operation.operationId);
    expect(new Set(ids).size).toBe(ids.length);

    const topTags = new Set(spec.tags.map((tag: any) => tag.name));
    for (const { path, method, operation } of operations) {
      expect(typeof operation.operationId).toBe("string");
      expect(typeof operation.summary).toBe("string");
      expect(typeof operation.description).toBe("string");
      expect(operation.description.trim().length).toBeGreaterThan(0);
      expect(operation.tags.length).toBeGreaterThan(0);
      for (const tag of operation.tags) {
        expect(topTags.has(tag)).toBe(true);
      }
      expect(Object.keys(operation.responses).length).toBeGreaterThan(0);
      expect(["get", "post", "put", "patch", "delete"]).toContain(method);
      expect(path.startsWith("/api/v1") || path === "/healthz").toBe(true);
    }

    const apiIds = operations
      .map(({ operation }) => operation["x-api-id"])
      .filter((id: unknown) => typeof id === "string" && /^API-\d+$/.test(id));
    expect(apiIds.length).toBeGreaterThan(0);

    for (const [name, schema] of Object.entries<any>(spec.components.schemas)) {
      expect(typeof schema.description, name).toBe("string");
      expect(schema.description.trim().length, name).toBeGreaterThan(0);
    }
  });

  test("专家列表支持可重复 workflowId 过滤", () => {
    const operation = spec.paths["/api/v1/experts"].get;
    const parameter = operation.parameters.find((item: any) => item.name === "workflowId");
    expect(parameter).toMatchObject({
      in: "query",
      required: false,
      style: "form",
      explode: true,
      schema: {
        type: "array",
        items: { type: "string", format: "uuid" },
      },
    });
  });

  test("运行列表支持执行节点/工作区过滤与 queue 排序", () => {
    const operation = spec.paths["/api/v1/runs"].get;
    const clientId = operation.parameters.find((item: any) => item.name === "clientId");
    const workspacePath = operation.parameters.find((item: any) => item.name === "workspacePath");
    const sort = operation.parameters.find((item: any) => item.name === "sort");
    expect(clientId).toMatchObject({ in: "query", required: false, schema: { type: "string" } });
    expect(workspacePath).toMatchObject({ in: "query", required: false, schema: { type: "string" } });
    expect(sort).toMatchObject({
      in: "query",
      required: false,
      schema: { type: "string", enum: ["created", "queue"], default: "created" },
    });
  });

  test("核心 DTO 字段都带说明", () => {
    const core = [
      "HarnessListItem",
      "HarnessClientBinding",
      "HarnessCreate",
      "HarnessDetail",
      "HarnessProxyInput",
      "HarnessProxyView",
      "ToolListItem",
      "ToolCreate",
      "ToolDetail",
      "SkillListItem",
      "SkillDetail",
      "SkillDraft",
      "SkillDraftSave",
      "SkillDraftFileResult",
      "SkillSaveResult",
      "SkillImportResult",
      "ExpertListItem",
      "ExpertBase",
      "ExpertSkillPreview",
      "ExpertCreate",
      "ExpertAggregatePatch",
      "ExpertDetail",
      "ReferencePage",
      "ErrorDetail",
    ];
    for (const name of core) {
      const schema = spec.components.schemas[name];
      const parts = schema.allOf ?? [schema];
      for (const part of parts) {
        for (const [property, value] of Object.entries<any>(part.properties ?? {})) {
          expect(typeof value.description, `${name}.${property}`).toBe("string");
          expect(value.description.trim().length, `${name}.${property}`).toBeGreaterThan(0);
        }
      }
    }
  });

  test("请求 DTO 的必填字段与实现一致", () => {
    const toolParam = spec.components.schemas.ToolParam;
    expect(toolParam.required).toContain("key");
    expect(toolParam.required).toContain("type");
    expect(toolParam.required).not.toContain("description");
  });

  test("工作流契约：排序、透明布局、创建必填图与 updatedBy", () => {
    const sort = spec.components.schemas.WorkflowSort;
    expect(sort.enum).toEqual(["name:asc", "name:desc", "updatedAt:asc", "updatedAt:desc"]);
    expect(sort.default).toBe("updatedAt:desc");

    const stage = spec.components.schemas.WorkflowStage;
    expect(stage.properties.description.maxLength).toBe(500);
    expect(stage.properties.layout.type).toBe("object");
    expect(stage.properties.layout.additionalProperties).toBe(true);
    const node = spec.components.schemas.WorkflowNode;
    expect(node.properties.layout.type).toBe("object");
    expect(node.properties.layout.additionalProperties).toBe(true);
    expect(node.properties.resetContextOnReentry.type).toBe("boolean");
    expect(node.properties.resetContextOnReentry.default).toBe(false);
    expect(typeof node.properties.resetContextOnReentry.description).toBe("string");
    expect(node.required).not.toContain("resetContextOnReentry");
    const graph = spec.components.schemas.WorkflowGraph;
    expect(graph.properties.viewport.type).toBe("object");
    expect(graph.properties.viewport.additionalProperties).toBe(true);
    expect(spec.components.schemas.WorkflowLayout).toBeUndefined();
    expect(spec.components.schemas.WorkflowLayoutViewport).toBeUndefined();

    expect(spec.components.schemas.WorkflowCreate.required).toContain("graph");
    expect(spec.components.schemas.WorkflowMutationResult.required).toEqual([
      "id",
      "revision",
      "warnings",
    ]);
    expect(spec.components.schemas.WorkflowSummary.required).toContain("updatedBy");
    expect(spec.paths["/api/v1/workflows"].post.responses["201"].content["application/json"].schema.$ref)
      .toBe("#/components/schemas/WorkflowMutationResult");
    expect(spec.paths["/api/v1/workflows/{id}/copy"].post.responses["201"].content["application/json"].schema.$ref)
      .toBe("#/components/schemas/WorkflowMutationResult");
  });

  test("运行初始资料媒体类型闭集为 7 类，内容响应覆盖图片与通用附件", () => {
    const schema = spec.components.schemas.RunInputView;
    expect(schema.properties.mediaType.enum).toEqual([
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "text/markdown",
      "application/zip",
      "application/octet-stream",
    ]);
    const content = spec.paths["/api/v1/runs/{id}/inputs/{inputId}/content"].get.responses["200"].content;
    expect(Object.keys(content)).toEqual([
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "text/markdown",
      "application/zip",
      "application/octet-stream",
    ]);
    expect(spec.paths["/api/v1/run-inputs"].post.description).toContain("初始资料");
    expect(spec.paths["/api/v1/runs/{id}/inputs"].get.description).toContain("初始资料");
    expect(spec.paths["/api/v1/runs/{id}/inputs/{inputId}/content"].get.description).toContain("初始资料");
  });

  test("components 完整，所有 $ref 都可解析", () => {
    expect(Object.keys(spec.components.parameters)).toHaveLength(12);
    expect(Object.keys(spec.components.schemas)).toHaveLength(174);
    expect(Object.keys(spec.components.responses)).toHaveLength(12);

    const refs = [...text.matchAll(/\$ref['"]?\s*:\s*['"]?#\/components\/([^'"]+)['"]?/g)].map(
      (match) => match[1]!,
    );
    expect(refs.length).toBe(991);
    const missing: string[] = [];
    for (const ref of new Set(refs)) {
      let current: any = spec.components;
      for (const segment of ref.split("/")) {
        current = current?.[segment];
      }
      if (current === undefined) missing.push(ref);
    }
    expect(missing).toEqual([]);
  });

  test("servers 为相对地址，文档端点不进入业务 paths", () => {
    expect(spec.servers).toEqual([
      {
        url: "/",
        description: "当前文档所在服务；业务路径已包含 /api/v1，/healthz 不在版本内。",
      },
    ]);
    expect(spec.paths["/docs"]).toBeUndefined();
    expect(spec.paths["/openapi.yaml"]).toBeUndefined();
  });
});

describe("Skill 导入契约（SKP-16）", () => {
  test("SKP-16 路径、multipart 请求、响应与导入结果 schema 稳定", () => {
    const path = spec.paths["/api/v1/skills/import"];
    expect(path).toBeDefined();
    expect(path.parameters.map((item: any) => item.$ref)).toEqual([
      "#/components/parameters/Actor",
      "#/components/parameters/RequestId",
    ]);
    const operation = path.post;
    expect(operation["x-api-id"]).toBe("SKP-16");
    expect(operation.operationId).toBe("importSkillMarkdown");
    expect(operation["x-component-method"]).toBe("skill.importMarkdown");
    expect(operation.tags).toContain("Skill");
    expect(operation.summary).toContain("SKP-16");
    expect(operation.description).toContain("multipart/form-data");
    expect(operation.description).toContain("16384");
    expect(operation.description).toContain("Location");
    expect(operation.description).toContain("404");

    const schema =
      operation.requestBody.content["multipart/form-data"].schema;
    expect(operation.requestBody.required).toBe(true);
    expect(schema.required).toEqual(["file", "categoryCode"]);
    expect(Object.keys(schema.properties)).toEqual([
      "file",
      "categoryCode",
      "tags",
      "name",
      "slug",
      "description",
    ]);
    expect(schema.properties.file).toMatchObject({
      type: "string",
      format: "binary",
    });
    expect(schema.properties.tags).toMatchObject({
      type: "array",
      items: { type: "string" },
    });

    expect(operation.responses["201"].content["application/json"].schema.$ref).toBe(
      "#/components/schemas/SkillImportResult",
    );
    expect(operation.responses["201"].headers.Location).toBeDefined();
    expect(operation.responses["400"].$ref).toBe("#/components/responses/BadRequest");
    expect(operation.responses["409"].$ref).toBe("#/components/responses/Conflict");
    expect(operation.responses["415"].$ref).toBe(
      "#/components/responses/UnsupportedMediaType",
    );
    expect(operation.responses["422"].$ref).toBe(
      "#/components/responses/UnprocessableEntity",
    );
    expect(operation.responses["500"].$ref).toBe(
      "#/components/responses/InternalError",
    );
    expect(operation.responses["503"].$ref).toBe(
      "#/components/responses/ServiceUnavailable",
    );

    const result = spec.components.schemas.SkillImportResult;
    expect(result.required).toEqual([
      "id",
      "revision",
      "name",
      "slug",
      "version",
      "updatedAt",
    ]);
    expect(result.properties.id).toMatchObject({ type: "string", format: "uuid" });
    expect(result.properties.revision.minimum).toBe(1);
    expect(result.properties.name).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: 80,
    });
    expect(result.properties.slug).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: 64,
      pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
    });
    expect(result.properties.version.pattern).toBe("^v[0-9]+\\.[0-9]+$");
    expect(result.properties.updatedAt.format).toBe("date-time");
  });
});

describe("运行列表摘要契约", () => {
  test("RunSummary 含 intentPreview，RunDetail 继承且不重复定义", () => {
    const summary = spec.components.schemas.RunSummary;
    expect(summary.required).toContain("intentPreview");
    expect(summary.properties.intentPreview.type).toBe("string");
    expect(summary.properties.intentPreview.maxLength).toBe(160);
    expect(summary.properties.intentPreview.description).toContain("RunDetail.intentMarkdown");

    const detail = spec.components.schemas.RunDetail;
    expect(detail.allOf[0].$ref).toBe("#/components/schemas/RunSummary");
    expect(detail.allOf[1].properties.intentPreview).toBeUndefined();
  });
});

describe("运行提示词契约", () => {
  test("RunDetail 含 intentMarkdown；API-62 与 RunNodePrompt 形状稳定", () => {
    const runDetail = spec.components.schemas.RunDetail;
    const detailPart = runDetail.allOf[1];
    expect(detailPart.required).toContain("intentMarkdown");
    expect(detailPart.properties.intentMarkdown.type).toBe("string");

    const operation = spec.paths["/api/v1/runs/{id}/nodes/{nodeId}/prompts"].get;
    expect(operation["x-api-id"]).toBe("API-62");
    expect(operation.operationId).toBe("listRunNodePrompts");
    expect(operation["x-component-method"]).toBe("run.listNodePrompts");
    expect(operation.responses["200"].content["application/json"].schema.$ref).toBe(
      "#/components/schemas/RunNodePromptList",
    );

    const prompt = spec.components.schemas.RunNodePrompt;
    expect(prompt.required).toEqual([
      "visit",
      "taskId",
      "attempt",
      "state",
      "prompt",
      "resumePrompt",
      "createdAt",
      "dispatchedAt",
      "finishedAt",
    ]);
    expect(prompt.properties.resumePrompt.nullable).toBe(true);
    expect(prompt.properties.resumePrompt.type).toBe("string");
    expect(prompt.properties.state.enum).toEqual(["queued", "dispatched", "done"]);
    expect(prompt.properties.dispatchedAt.nullable).toBe(true);
    expect(prompt.properties.finishedAt.nullable).toBe(true);
    expect(spec.components.schemas.RunNodePromptList.required).toEqual(["runId", "nodeId", "items"]);
  });
});

describe("节点子代理观测契约", () => {
  test("TC-RUN-065 API-88/API-89 路径、参数与 DTO 描述稳定", () => {
    const list = spec.paths["/api/v1/runs/{id}/nodes/{nodeId}/subagents"].get;
    expect(list["x-api-id"]).toBe("API-88");
    expect(list.operationId).toBe("listRunNodeSubagents");
    expect(list["x-component-method"]).toBe("run.listNodeSubagents");
    expect(list.tags).toContain("Run");
    expect(list.responses["200"].content["application/json"].schema.$ref).toBe(
      "#/components/schemas/RunSubagentList",
    );
    const listParams = list.parameters.map((item: any) => item.name);
    expect(listParams).toEqual(["visit", "cursor", "limit"]);
    const listLimit = list.parameters.find((item: any) => item.name === "limit");
    expect(listLimit.schema).toMatchObject({ type: "integer", minimum: 1, maximum: 200, default: 100 });
    expect(list.responses["409"].$ref).toBe("#/components/responses/Conflict");
    expect(list.responses["410"].$ref).toBe("#/components/responses/SubagentGone");
    expect(list.responses["422"].$ref).toBe("#/components/responses/SubagentUnreadable");

    const detail = spec.paths["/api/v1/runs/{id}/nodes/{nodeId}/subagents/{subagentRef}"].get;
    expect(detail["x-api-id"]).toBe("API-89");
    expect(detail.operationId).toBe("getRunNodeSubagent");
    expect(detail["x-component-method"]).toBe("run.getNodeSubagent");
    expect(detail.responses["200"].content["application/json"].schema.$ref).toBe(
      "#/components/schemas/RunSubagentDetail",
    );
    const detailParams = detail.parameters.map((item: any) => item.name);
    expect(detailParams).toEqual(["visit", "cursor", "limit"]);
    const detailCursor = detail.parameters.find((item: any) => item.name === "cursor");
    expect(detailCursor.schema.pattern).toBe("^[0-9]+$");
    const refParam = spec.components.parameters.SubagentRef;
    expect(refParam).toMatchObject({
      name: "subagentRef",
      in: "path",
      required: true,
      schema: { type: "string", pattern: "^sa_[A-Za-z0-9_-]{22}$" },
    });

    const subagent = spec.components.schemas.RunSubagent;
    expect(subagent.description.length).toBeGreaterThan(0);
    expect(subagent.required).toEqual([
      "subagentRef",
      "name",
      "label",
      "mode",
      "provider",
      "agentProvider",
      "agentModel",
      "reasoningEffort",
      "state",
      "endReason",
      "availability",
      "depth",
      "path",
      "parentRef",
      "createdAt",
      "startedAt",
      "finishedAt",
      "lastEventAt",
      "turnCount",
    ]);
    expect(subagent.properties.state.enum).toEqual([
      "active",
      "completed",
      "failed",
      "cancelled",
      "interrupted",
      "unknown",
    ]);
    expect(subagent.properties.availability.enum).toEqual([
      "available",
      "external",
      "missing",
      "corrupt",
      "unsupported",
    ]);
    expect(subagent.properties.endReason.nullable).toBe(true);

    const listSchema = spec.components.schemas.RunSubagentList;
    expect(listSchema.required).toEqual([
      "runId",
      "nodeId",
      "visit",
      "sessionLinked",
      "items",
      "truncated",
      "fetchedAt",
    ]);
    expect(listSchema.properties.visit.nullable).toBe(true);

    const event = spec.components.schemas.RunSubagentEvent;
    expect(event.required).toEqual(["seq", "ts", "kind", "event", "message"]);
    expect(event.properties.kind.enum).toEqual([
      "message",
      "thought",
      "tool_call",
      "tool_result",
      "usage",
      "phase",
      "error",
      "other",
    ]);
    expect(event.properties.event.enum).toContain("assistant_attempt");
    expect(event.properties.data.properties.turn).toBeDefined();
    expect(event.properties.data.properties.step).toBeDefined();

    const detailSchema = spec.components.schemas.RunSubagentDetail;
    expect(detailSchema.required).toContain("events");
    expect(detailSchema.properties.output.nullable).toBe(true);
    expect(detailSchema.properties.error.nullable).toBe(true);
    expect(detailSchema.properties.usage.nullable).toBe(true);
    expect(detailSchema.properties.events.$ref).toBe("#/components/schemas/RunSubagentEventPage");

    const eventPage = spec.components.schemas.RunSubagentEventPage;
    expect(eventPage.properties.items.items.$ref).toBe("#/components/schemas/RunSubagentEvent");

    const gone = spec.components.responses.SubagentGone.description;
    expect(gone).toContain("observation_gone");
    expect(gone).toContain("subagent_gone");
    expect(spec.components.responses.SubagentUnreadable.description).toContain("subagent_unreadable");
  });
});

describe("Harness 代理配置契约（REQ-0114）", () => {
  test("HarnessProxyInput/View 字段、必填、枚举与口令回显规则", () => {
    const input = spec.components.schemas.HarnessProxyInput;
    expect(input.type).toBe("object");
    expect(input.required).toEqual(["type", "host", "port"]);
    expect(input.properties.type.enum).toEqual(["socks5", "http"]);
    expect(input.properties.host).toMatchObject({ type: "string", minLength: 1, maxLength: 255 });
    expect(input.properties.port).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 65535,
    });
    expect(input.properties.username.nullable).toBe(true);
    expect(input.properties.password.nullable).toBe(true);
    expect(input.properties.password.writeOnly).toBe(true);
    expect(input.description).toContain("保留");
    expect(input.description).toContain("清空");

    const view = spec.components.schemas.HarnessProxyView;
    expect(view.required).toEqual(["type", "host", "port", "username", "passwordSet"]);
    expect(view.properties.type.enum).toEqual(["socks5", "http"]);
    expect(view.properties.username.nullable).toBe(true);
    expect(view.properties.passwordSet.type).toBe("boolean");
    expect(view.properties.password).toBeUndefined();

    const listItem = spec.components.schemas.HarnessListItem;
    expect(listItem.required).toContain("proxy");
    expect(listItem.properties.proxy.$ref).toBe("#/components/schemas/HarnessProxyView");
    expect(listItem.properties.proxy.nullable).toBe(true);
    expect(listItem.description).toContain("代理摘要");

    for (const name of ["HarnessCreate", "HarnessUpdate"]) {
      const schema = spec.components.schemas[name];
      expect(schema.properties.proxy.$ref).toBe("#/components/schemas/HarnessProxyInput");
      expect(schema.properties.proxy.nullable).toBe(true);
      expect(typeof schema.properties.proxy.description).toBe("string");
      expect(schema.description).toContain("proxy");
    }
    expect(spec.components.schemas.HarnessUpdate.properties.proxy.description).toContain("保留");
    expect(spec.components.schemas.HarnessUpdate.properties.proxy.description).toContain("清空");
  });
});

describe("Dashboard 统计契约（API-90）", () => {
  test("TC-STA-040 API-90 路径、参数与 DashboardStats schema 稳定", () => {
    const operation = spec.paths["/api/v1/stats/dashboard"].get;
    expect(operation["x-api-id"]).toBe("API-90");
    expect(operation.operationId).toBe("getDashboardStats");
    expect(operation["x-component-method"]).toBe("run.getDashboardStats");
    expect(operation.tags).toContain("Stats");
    const names = operation.parameters.map((item: any) => item.name ?? item.$ref);
    expect(names).toEqual(["range", "workflowId", "harnessId"]);
    const pathParams = spec.paths["/api/v1/stats/dashboard"].parameters.map(
      (item: any) => item.$ref,
    );
    expect(pathParams).toEqual([
      "#/components/parameters/Actor",
      "#/components/parameters/RequestId",
    ]);
    const range = operation.parameters.find((item: any) => item.name === "range");
    expect(range).toMatchObject({
      in: "query",
      required: false,
      schema: {
        type: "string",
        enum: ["24h", "7d", "30d", "all"],
        default: "7d",
      },
    });
    for (const field of ["workflowId", "harnessId"]) {
      const parameter = operation.parameters.find((item: any) => item.name === field);
      expect(parameter).toMatchObject({
        in: "query",
        required: false,
        schema: { type: "string", format: "uuid" },
      });
    }
    expect(
      operation.responses["200"].content["application/json"].schema.$ref,
    ).toBe("#/components/schemas/DashboardStats");

    const stats = spec.components.schemas.DashboardStats;
    expect(stats.required).toEqual([
      "generatedAt",
      "window",
      "filters",
      "overview",
      "execution",
      "timing",
      "tokens",
      "assets",
      "schedule",
    ]);
    expect(spec.components.schemas.DashboardExecution.required).toEqual([
      "runsByState",
      "runsByOutcome",
      "nodeStates",
      "taskOutcomes",
      "trend",
      "byWorkflow",
      "byHarness",
      "byExpert",
    ]);
    expect(spec.components.schemas.StatsRunStateCount.properties.state.enum).toEqual([
      "created",
      "queued",
      "running",
      "waiting_confirm",
      "waiting_resume",
      "done",
    ]);
    expect(spec.components.schemas.StatsNodeStateCount.properties.state.enum).toEqual([
      "queued",
      "dispatched",
      "waiting_confirm",
      "waiting_resume",
      "succeeded",
      "rejected",
      "failed",
    ]);
    expect(spec.components.schemas.StatsTaskOutcomeCount.properties.outcome.enum).toEqual([
      "succeeded",
      "failed",
      "cancelled",
      "timeout",
    ]);
    expect(spec.components.schemas.StatsRunOutcomeCount.properties.outcome.enum).toEqual([
      "succeeded",
      "failed",
      "cancelled",
    ]);
    expect(spec.components.schemas.StatsDuration.properties.samples.type).toBe("integer");
    expect(spec.components.schemas.StatsDuration.properties.avg.nullable).toBe(true);
    expect(spec.components.schemas.StatsDuration.properties.p90.nullable).toBe(true);
    expect(spec.components.schemas.StatsRunSummary.properties.successRate.nullable).toBe(true);
    expect(spec.components.schemas.StatsTokenCoverage.properties.ratio.nullable).toBe(true);
    for (const name of ["byWorkflow", "byHarness", "byExpert"]) {
      expect(spec.components.schemas.DashboardExecution.properties[name].maxItems).toBe(10);
      expect(spec.components.schemas.DashboardTokens.properties[name].maxItems).toBe(10);
    }
    expect(spec.paths["/api/v1/stats/dashboard"].get.responses["400"].$ref).toBe(
      "#/components/responses/BadRequest",
    );
  });
});

describe("外部中断、续跑提示词与人工暂停终止契约（REQ-0115）", () => {
  test("API-45 停止运行：可选 RunCancelRequest、400/409 响应与 pause/terminate 语义", () => {
    const operation = spec.paths["/api/v1/runs/{id}/cancel"].post;
    expect(operation["x-api-id"]).toBe("API-45");
    expect(operation.operationId).toBe("cancelRun");
    expect(operation["x-component-method"]).toBe("run.cancel");
    expect(operation.description).toContain("mode=pause");
    expect(operation.description).toContain("mode=terminate");
    expect(operation.requestBody.required).toBe(false);
    expect(operation.requestBody.content["application/json"].schema.$ref).toBe(
      "#/components/schemas/RunCancelRequest",
    );
    expect(operation.responses["200"].content["application/json"].schema.$ref).toBe(
      "#/components/schemas/RunDetail",
    );
    expect(operation.responses["400"].$ref).toBe("#/components/responses/BadRequest");
    expect(operation.responses["409"].$ref).toBe("#/components/responses/Conflict");

    const request = spec.components.schemas.RunCancelRequest;
    expect(request.type).toBe("object");
    expect(request.required).toBeUndefined();
    expect(Object.keys(request.properties)).toEqual(["mode"]);
    expect(request.properties.mode.type).toBe("string");
    expect(request.properties.mode.enum).toEqual(["pause", "terminate"]);
    expect(request.properties.mode.default).toBe("terminate");
    expect(request.properties.mode.description).toContain("pause");
    expect(request.properties.mode.description).toContain("terminate");
  });

  test("API-54 继续执行：可选 RunResumeRequest、400 响应与提示词/409 语义", () => {
    const operation = spec.paths["/api/v1/runs/{id}/nodes/{nodeId}/resume"].post;
    expect(operation["x-api-id"]).toBe("API-54");
    expect(operation.operationId).toBe("resumeRunNode");
    expect(operation["x-component-method"]).toBe("run.resumeNode");
    expect(operation.description).toContain("waiting_resume");
    expect(operation.description).toContain("16384");
    expect(operation.description).toContain("external");
    expect(operation.description).toContain("manual_pause");
    expect(operation.requestBody.required).toBe(false);
    expect(operation.requestBody.content["application/json"].schema.$ref).toBe(
      "#/components/schemas/RunResumeRequest",
    );
    expect(operation.responses["400"].$ref).toBe("#/components/responses/BadRequest");

    const request = spec.components.schemas.RunResumeRequest;
    expect(request.type).toBe("object");
    expect(request.required).toBeUndefined();
    expect(Object.keys(request.properties)).toEqual(["prompt"]);
    expect(request.properties.prompt.type).toBe("string");
    expect(request.properties.prompt.description).toContain("trim");
    expect(request.properties.prompt.description).toContain("16384");
    expect(request.properties.prompt.description).toContain("400");
  });

  test("RunInterruptKind 与运行/节点/提示词 DTO 新增字段", () => {
    const kind = spec.components.schemas.RunInterruptKind;
    expect(kind.type).toBe("string");
    expect(kind.enum).toEqual(["timeout", "external", "manual_pause"]);
    expect(kind.description).toContain("waiting_resume");

    const summary = spec.components.schemas.RunSummary;
    expect(summary.required).toContain("interruptKind");
    expect(summary.properties.interruptKind.nullable).toBe(true);
    expect(summary.properties.interruptKind.allOf[0].$ref).toBe(
      "#/components/schemas/RunInterruptKind",
    );
    expect(summary.properties.humanWaitMs.description).toContain("外部");
    expect(summary.properties.humanWaitMs.description).toContain("人工暂停");

    const node = spec.components.schemas.RunNodeView;
    expect(node.required).toContain("interruptKind");
    expect(node.required).toContain("resumeCount");
    expect(node.properties.interruptKind.nullable).toBe(true);
    expect(node.properties.interruptKind.allOf[0].$ref).toBe(
      "#/components/schemas/RunInterruptKind",
    );
    expect(node.properties.resumeCount).toMatchObject({
      type: "integer",
      minimum: 0,
      default: 0,
    });
    expect(node.properties.error.description).toContain("manual_pause");
    expect(node.properties.error.description).toContain("external_gateway_auth_failed");

    const error = spec.components.schemas.RunError;
    for (const code of [
      "manual_pause",
      "external_gateway_auth_failed",
      "external_upstream_unavailable",
      "external_network_failed",
    ]) {
      expect(error.properties.code.description).toContain(code);
    }
    expect(spec.components.schemas.RunState.description).toContain("外部可续跑中断");
    expect(spec.components.schemas.RunNodeState.description).toContain("人工暂停");
  });
});
