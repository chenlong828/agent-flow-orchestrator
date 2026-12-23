/**
 * 跨仓图片原始字节探针：用 client 当前实现的观测 HTTP 面，经编排侧
 * `CMP-observability-client` 适配器读取 O-12/W-04。仅用于本工序验证，
 * 不进入生产代码；运行：`bun docs/works/2026-12-23-image-preview/probe/cross-repo-image-raw.ts`。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createObservabilityClient } from "../../../../src/components/observability-client/index.ts";
import {
  ClientObservabilityHttpError,
  PreviewImageTooLargeError,
  UnsupportedFileError,
} from "../../../../src/core/kernel/index.ts";
import { FileAttemptStore } from "../../../../../agent-flow-client/src/components/observer/attempt-store.ts";
import { SessionRichHub } from "../../../../../agent-flow-client/src/components/observer/rich-hub.ts";
import { FileSessionArchive } from "../../../../../agent-flow-client/src/components/observer/session-archive.ts";
import { startObserverServer } from "../../../../../agent-flow-client/src/components/observer/server.ts";
import { WorkspaceFileReader } from "../../../../../agent-flow-client/src/components/workspace/files.ts";
import { AbsoluteWorkspaceFiles } from "../../../../../agent-flow-client/src/components/workspace-files/files.ts";
import { FileRunRegistry } from "../../../../../agent-flow-client/src/components/store/runs.ts";

const FIXTURES = join(import.meta.dir, "../fixtures");
const IMAGE_FILES = [
  ["pixel.png", "image/png"],
  ["pixel.jpg", "image/jpeg"],
  ["pixel.gif", "image/gif"],
  ["pixel.webp", "image/webp"],
  ["pixel.bmp", "image/bmp"],
  ["pixel.avif", "image/avif"],
] as const;

const stateRoot = await mkdtemp(join(tmpdir(), "af-image-raw-probe-"));
const taskSpace = join(stateRoot, "task-space");
const workspace = join(stateRoot, "workspace");
await mkdir(taskSpace, { recursive: true });
await mkdir(workspace, { recursive: true });

const runs = new FileRunRegistry({ stateRoot });
await runs.init();
await runs.upsert({
  runId: "run-1",
  instanceId: "instance-1",
  workspacePath: workspace,
  taskSpacePath: taskSpace,
});
const attempts = new FileAttemptStore({ stateRoot });
const rich = new SessionRichHub();
const archive = new FileSessionArchive({ stateRoot });
const files = new WorkspaceFileReader();
const workspaceFiles = new AbsoluteWorkspaceFiles();

const config = {
  enabled: true,
  required: false,
  bind: "127.0.0.1",
  port: 0,
  advertiseUrl: "http://127.0.0.1:17890/api/v1/observability",
  token: null as string | null,
  maxStreams: 20,
  rawEnabled: true,
  richStreamEnabled: true,
  workspaceFilesEnabled: true,
  retentionDays: 7,
  maxBytes: 1024 * 1024,
  maxAttemptEventBytes: 1024 * 1024,
};
const observeConfig = (workspaceFilesEnabled: boolean) => ({ ...config, workspaceFilesEnabled });
const deps = {
  config,
  stateRoot,
  attempts,
  rich,
  runs,
  files,
  workspaceFiles,
  archive,
};

function adapterFor(base: string) {
  return createObservabilityClient({
    directory: {
      register: () => undefined,
      resolve: (clientId) => (clientId === "client-1" ? { url: base } : null),
    },
    credentials: { clientToken: async () => null },
  });
}

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  return Buffer.from(await new Response(stream).arrayBuffer());
}

const server = startObserverServer(deps);
const base = `http://127.0.0.1:${server.port}/api/v1/observability`;
const adapter = adapterFor(base);
const output: Record<string, unknown> = {};

try {
  await Bun.sleep(20);
  for (const [name, expectedType] of IMAGE_FILES) {
    await writeFile(join(taskSpace, name), await readFile(join(FIXTURES, name)));
    await writeFile(join(workspace, name), await readFile(join(FIXTURES, name)));
    const raw = await adapter.readFileRaw({
      clientId: "client-1",
      runId: "run-1",
      root: "task-space",
      path: name,
    });
    const actual = await bytesOf(raw.stream);
    if (raw.mediaType !== expectedType || !actual.equals(await readFile(join(FIXTURES, name)))) {
      throw new Error(`O-12 ${name} 字节或 mediaType 不一致`);
    }
  }
  output.o12 = "6 formats ok";

  const workspaceRaw = await adapter.readWorkspaceFileRaw({
    clientId: "client-1",
    path: join(workspace, "pixel.png"),
  });
  if (workspaceRaw.mediaType !== "image/png") throw new Error("W-04 mediaType 不一致");
  if (!(await bytesOf(workspaceRaw.stream)).equals(await readFile(join(FIXTURES, "pixel.png")))) {
    throw new Error("W-04 字节不一致");
  }
  output.w04 = "ok";

  for (const bad of ["not-image.png", "vector.svg", "document.pdf", "archive.zip"]) {
    await writeFile(join(taskSpace, bad), await readFile(join(FIXTURES, bad)));
    let error: unknown;
    try {
      await adapter.readFileRaw({ clientId: "client-1", runId: "run-1", root: "task-space", path: bad });
    } catch (caught) {
      error = caught;
    }
    if (!(error instanceof UnsupportedFileError)) {
      throw new Error(`${bad} 未映射为 UnsupportedFileError：${String(error)}`);
    }
  }
  output.unsupported = "4 negatives ok";

  const basePng = await readFile(join(FIXTURES, "pixel.png"));
  await writeFile(join(taskSpace, "exact.png"), Buffer.concat([basePng, Buffer.alloc(8 * 1024 * 1024 - basePng.length)]));
  await writeFile(join(taskSpace, "oversize.png"), Buffer.concat([basePng, Buffer.alloc(8 * 1024 * 1024 + 1 - basePng.length)]));
  const exact = await adapter.readFileRaw({
    clientId: "client-1",
    runId: "run-1",
    root: "task-space",
    path: "exact.png",
  });
  if ((await bytesOf(exact.stream)).length !== 8 * 1024 * 1024) throw new Error("恰好 8 MiB 读取失败");
  let oversizeError: unknown;
  try {
    await adapter.readFileRaw({
      clientId: "client-1",
      runId: "run-1",
      root: "task-space",
      path: "oversize.png",
    });
  } catch (caught) {
    oversizeError = caught;
  }
  if (!(oversizeError instanceof PreviewImageTooLargeError)) {
    throw new Error(`超限未映射为 PreviewImageTooLargeError：${String(oversizeError)}`);
  }
  output.limit = "exact 8 MiB ok; 8 MiB + 1 => 413 mapped";

  const offServer = startObserverServer({
    ...deps,
    config: observeConfig(false),
  });
  const offAdapter = adapterFor(`http://127.0.0.1:${offServer.port}/api/v1/observability`);
  const offRunImage = await offAdapter.readFileRaw({
    clientId: "client-1",
    runId: "run-1",
    root: "task-space",
    path: "pixel.png",
  });
  if ((await bytesOf(offRunImage.stream)).length !== basePng.length) throw new Error("O-12 被工作区开关影响");
  let offError: unknown;
  try {
    await offAdapter.readWorkspaceFileRaw({ clientId: "client-1", path: join(workspace, "pixel.png") });
  } catch (caught) {
    offError = caught;
  }
  if (
    !(offError instanceof ClientObservabilityHttpError)
    || offError.status !== 403
    || offError.clientCode !== "workspace_files_disabled"
  ) {
    throw new Error(`W-04 关闭未保留 403 workspace_files_disabled：${String(offError)}`);
  }
  offServer.stop();
  output.switch = "O-12 independent; W-04 disabled => 403";

  console.log(JSON.stringify({ result: "CROSS_REPO_IMAGE_RAW_OK", ...output }, null, 2));
} finally {
  server.stop();
  await rm(stateRoot, { recursive: true, force: true });
}
