import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, callRaw, createTestContext, type TestContext } from "../../helpers/app.ts";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import {
  EXECUTOR_PROTOCOL,
  createRunFixture,
  getRun,
  listRuns,
  nextTask,
  pollWithCapabilities,
  startRun,
  uploadRunInput,
} from "../../helpers/run.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

let ctx: TestContext;

function graphLinear(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId },
      { id: "n3", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
    ],
  };
}

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
    "base64",
  ),
);

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetBusinessData();
});

afterAll(async () => {
  await closeTestDb();
});

describe("API-57/58 与 run 初始资料读取", () => {
  test("上传、启动绑定、prompt 清单、产品与执行面读取", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    await pollWithCapabilities(ctx, fixture.token);

    const first = await uploadRunInput(ctx, PNG, "01-界面.png");
    const second = await uploadRunInput(ctx, PNG, "02-界面.png");
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.inputId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);

    const started = await startRun(ctx, fixture, {
      workspacePath: "/work/http-inputs",
      intentMarkdown: "按图片实现",
      inputs: [{ inputId: first.body.inputId }, { inputId: second.body.inputId }],
    });
    expect(started.status).toBe(201);
    const runId = started.body.runId as string;

    const listed = await call(ctx.app, "GET", `/api/v1/runs/${runId}/inputs`);
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((item: any) => item.name)).toEqual(["01-界面.png", "02-界面.png"]);

    const content = await callRaw(ctx.app, "GET", `/api/v1/runs/${runId}/inputs/${first.body.inputId}/content`);
    expect(content.status).toBe(200);
    expect(content.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await content.arrayBuffer())).toEqual(PNG);

    const task = await nextTask(ctx, fixture.token);
    if (task === null) throw new Error("启动后没有派发任务");
    expect(task.runId).toBe(runId);
    expect(task.prompt).toContain("[初始资料]");
    expect(task.prompt).toContain("本次启动带 2 个初始资料（图片 2 个、附件 0 个）");
    expect(task.prompt).toContain("01-界面.png");
    expect(task.prompt).toContain("图片需要用 read_image 读取上面的绝对路径");

    const executorList = await call(ctx.app, "GET", `/api/v1/executor/runs/${runId}/inputs`, {
      headers: { ...EXECUTOR_PROTOCOL, authorization: `Bearer ${fixture.token}` },
    });
    expect(executorList.status).toBe(200);
    expect(executorList.body.items.map((item: any) => item.downloadPath)).toEqual([
      `/runs/${runId}/inputs/${first.body.inputId}`,
      `/runs/${runId}/inputs/${second.body.inputId}`,
    ]);

    const downloaded = await callRaw(
      ctx.app,
      "GET",
      `/api/v1/executor/runs/${runId}/inputs/${first.body.inputId}`,
      { headers: { ...EXECUTOR_PROTOCOL, authorization: `Bearer ${fixture.token}` } },
    );
    expect(downloaded.status).toBe(200);
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(PNG);
  });

  test("未声明能力时启动返回 client_unsupported，不建 run；暂存项可删除", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const uploaded = await uploadRunInput(ctx, PNG, "03-未声明.png");
    const started = await startRun(ctx, fixture, {
      workspacePath: "/work/http-unsupported",
      intentMarkdown: "x",
      inputs: [{ inputId: uploaded.body.inputId }],
    });
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe("client_unsupported");
    expect(started.body.error.message).toBe("执行节点不支持该能力");
    expect(started.body.error.details).toEqual({
      capability: "run-inputs",
      reason: "client_not_seen",
    });
    expect((await listRuns(ctx, `?workflowId=${fixture.workflowId}`)).body.total).toBe(0);
    const removed = await call(ctx.app, "DELETE", `/api/v1/run-inputs/${uploaded.body.inputId}`);
    expect(removed.status).toBe(204);
  });

  test("已绑定项 DELETE 返回 409；未知项 404", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    await pollWithCapabilities(ctx, fixture.token);
    const uploaded = await uploadRunInput(ctx, PNG, "04-已绑定.png");
    const started = await startRun(ctx, fixture, {
      workspacePath: "/work/http-bound",
      intentMarkdown: "x",
      inputs: [{ inputId: uploaded.body.inputId }],
    });
    expect(started.status).toBe(201);
    const removed = await call(ctx.app, "DELETE", `/api/v1/run-inputs/${uploaded.body.inputId}`);
    expect(removed.status).toBe(409);
    expect(removed.body.error.code).toBe("invalid_state");

    const unknown = "0191f2f0-9999-7000-8000-000000000099";
    expect((await call(ctx.app, "DELETE", `/api/v1/run-inputs/${unknown}`)).status).toBe(404);
  });

  test("附件上传与混合启动：映射、清洗、内容读取与 prompt 文案", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    await pollWithCapabilities(ctx, fixture.token, ["run-inputs", "run-input-attachments"]);
    const MD = new TextEncoder().encode("# 附件说明\n");
    const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

    const image = await uploadRunInput(ctx, PNG, "截图.png");
    const md = await uploadRunInput(ctx, MD, "docs/说明.MD", { mediaType: "image/png" });
    const zip = await uploadRunInput(ctx, ZIP, "pack.ZIP", { mediaType: "text/plain" });
    const other = await uploadRunInput(ctx, new TextEncoder().encode("raw bytes"), "data.xyz");
    expect([image.status, md.status, zip.status, other.status]).toEqual([201, 201, 201, 201]);
    expect(image.body).toMatchObject({ name: "截图.png", mediaType: "image/png" });
    expect(md.body).toMatchObject({ name: "说明.MD", mediaType: "text/markdown" });
    expect(zip.body).toMatchObject({ name: "pack.ZIP", mediaType: "application/zip" });
    expect(other.body).toMatchObject({ name: "data.xyz", mediaType: "application/octet-stream" });

    const started = await startRun(ctx, fixture, {
      workspacePath: "/work/http-attachments",
      intentMarkdown: "按附件实现",
      inputs: [
        { inputId: md.body.inputId },
        { inputId: image.body.inputId },
        { inputId: zip.body.inputId },
        { inputId: other.body.inputId },
      ],
    });
    expect(started.status).toBe(201);
    const runId = started.body.runId as string;

    const listed = await call(ctx.app, "GET", `/api/v1/runs/${runId}/inputs`);
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((item: any) => `${item.name}:${item.mediaType}`)).toEqual([
      "说明.MD:text/markdown",
      "截图.png:image/png",
      "pack.ZIP:application/zip",
      "data.xyz:application/octet-stream",
    ]);

    const mdContent = await callRaw(
      ctx.app,
      "GET",
      `/api/v1/runs/${runId}/inputs/${md.body.inputId}/content`,
    );
    expect(mdContent.status).toBe(200);
    expect(mdContent.headers.get("content-type")).toBe("text/markdown");
    expect(mdContent.headers.get("x-checksum-sha256")).toBe(md.body.sha256);
    expect(mdContent.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await mdContent.arrayBuffer())).toEqual(MD);

    const zipContent = await callRaw(
      ctx.app,
      "GET",
      `/api/v1/runs/${runId}/inputs/${zip.body.inputId}/content`,
    );
    expect(zipContent.status).toBe(200);
    expect(zipContent.headers.get("content-type")).toBe("application/zip");
    expect(new Uint8Array(await zipContent.arrayBuffer())).toEqual(ZIP);

    const task = await nextTask(ctx, fixture.token);
    if (task === null) throw new Error("启动后没有派发任务");
    expect(task.prompt).toContain("[初始资料] 本次启动带 4 个初始资料（图片 1 个、附件 3 个）");
    expect(task.prompt).toContain("- 说明.MD（text/markdown，");
    expect(task.prompt).toContain("- pack.ZIP（application/zip，");
    expect(task.prompt).toContain("图片需要用 read_image 读取上面的绝对路径");
    expect(task.prompt).toContain("附件按上面的绝对路径读取");
    expect(task.prompt).toContain("把这份清单写入 intent.md 的「初始资料」一节。");

    const executorList = await call(ctx.app, "GET", `/api/v1/executor/runs/${runId}/inputs`, {
      headers: { ...EXECUTOR_PROTOCOL, authorization: `Bearer ${fixture.token}` },
    });
    expect(executorList.status).toBe(200);
    expect(executorList.body.items.map((item: any) => item.mediaType)).toEqual([
      "text/markdown",
      "image/png",
      "application/zip",
      "application/octet-stream",
    ]);
    const downloaded = await callRaw(
      ctx.app,
      "GET",
      `/api/v1/executor/runs/${runId}/inputs/${md.body.inputId}`,
      { headers: { ...EXECUTOR_PROTOCOL, authorization: `Bearer ${fixture.token}` } },
    );
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("content-type")).toBe("text/markdown");
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(MD);
  });

  test("旧 client 只有 run-inputs：含附件启动 409 不建 run，纯图片仍 201", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    await pollWithCapabilities(ctx, fixture.token);
    const MD = new TextEncoder().encode("# 旧节点");
    const md = await uploadRunInput(ctx, MD, "note.md");
    const png = await uploadRunInput(ctx, PNG, "pic.png");

    const rejected = await startRun(ctx, fixture, {
      workspacePath: "/work/http-old-attach",
      intentMarkdown: "x",
      inputs: [{ inputId: md.body.inputId }],
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe("client_unsupported");
    expect(rejected.body.error.message).toBe("执行节点不支持该能力");
    expect(rejected.body.error.details).toEqual({
      capability: "run-input-attachments",
      reason: "capability_missing",
    });
    expect((await listRuns(ctx, `?workflowId=${fixture.workflowId}`)).body.total).toBe(0);
    expect((await call(ctx.app, "DELETE", `/api/v1/run-inputs/${md.body.inputId}`)).status).toBe(204);

    const imageStarted = await startRun(ctx, fixture, {
      workspacePath: "/work/http-old-image",
      intentMarkdown: "x",
      inputs: [{ inputId: png.body.inputId }],
    });
    expect(imageStarted.status).toBe(201);
  });

  test("能力校验顺序与缺失引用行不绕过 bind 400", async () => {
    const attachOnly = await createRunFixture(ctx, graphLinear);
    await pollWithCapabilities(ctx, attachOnly.token, ["run-input-attachments"]);
    const md = await uploadRunInput(ctx, new TextEncoder().encode("# a"), "note.md");
    const missingBase = await startRun(ctx, attachOnly, {
      workspacePath: "/work/http-cap-order",
      intentMarkdown: "x",
      inputs: [{ inputId: md.body.inputId }],
    });
    expect(missingBase.status).toBe(409);
    expect(missingBase.body.error.details).toEqual({
      capability: "run-inputs",
      reason: "capability_missing",
    });
    expect((await listRuns(ctx, `?workflowId=${attachOnly.workflowId}`)).body.total).toBe(0);

    const unseen = await createRunFixture(ctx, graphLinear);
    const unseenMd = await uploadRunInput(ctx, new TextEncoder().encode("# b"), "unseen.md");
    const unseenStart = await startRun(ctx, unseen, {
      workspacePath: "/work/http-unseen",
      intentMarkdown: "x",
      inputs: [{ inputId: unseenMd.body.inputId }],
    });
    expect(unseenStart.status).toBe(409);
    expect(unseenStart.body.error.details).toEqual({
      capability: "run-inputs",
      reason: "client_not_seen",
    });
    expect((await listRuns(ctx, `?workflowId=${unseen.workflowId}`)).body.total).toBe(0);

    const imageOnly = await createRunFixture(ctx, graphLinear);
    await pollWithCapabilities(ctx, imageOnly.token);
    const unknown = "0191f2f0-9999-7000-8000-000000000099";
    const missing = await startRun(ctx, imageOnly, {
      workspacePath: "/work/http-missing-input",
      intentMarkdown: "x",
      inputs: [{ inputId: unknown }],
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("validation_error");
    expect(missing.body.error.details).toEqual({
      field: "inputs",
      reason: "包含不存在的暂存项",
    });
    expect((await listRuns(ctx, `?workflowId=${imageOnly.workflowId}`)).body.total).toBe(0);
  });

  test("上传校验：空文件、ZIP 魔数不匹配返回 400，超限返回 413", async () => {
    const emptyForm = new FormData();
    emptyForm.append("file", new File([new Uint8Array(0)], "empty.md", { type: "text/markdown" }));
    const empty = await ctx.app(
      new Request("http://127.0.0.1:3000/api/v1/run-inputs", { method: "POST", body: emptyForm }),
    );
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({
      error: { code: "validation_error", details: { field: "file", reason: "文件不能为空" } },
    });

    const badZip = await uploadRunInput(ctx, new TextEncoder().encode("not a zip"), "bad.zip", {
      mediaType: "application/zip",
    });
    expect(badZip.status).toBe(400);
    expect(badZip.body.error).toMatchObject({
      code: "validation_error",
      details: { field: "file", reason: "ZIP 文件内容与扩展名不匹配" },
    });

    const oversized = new FormData();
    oversized.append(
      "file",
      new File([new Uint8Array(9 * 1024 * 1024) as unknown as BlobPart], "big.md", { type: "text/markdown" }),
    );
    const tooLarge = await ctx.app(
      new Request("http://127.0.0.1:3000/api/v1/run-inputs", { method: "POST", body: oversized }),
    );
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toMatchObject({
      error: { code: "payload_too_large", details: { limit: "run_input_file_bytes" } },
    });
  });
});
