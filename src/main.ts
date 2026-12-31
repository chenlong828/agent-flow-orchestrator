import { join } from "node:path";
import {
  createDb,
  createFileStore,
  createHealth,
  createObservabilityDirectory,
  createMigrator,
  ensureDatabase,
  systemClock,
  uuidv7Ids,
} from "./core/platform/index.ts";
import { loadConfig } from "./core/config/index.ts";
import {
  createHarnessAuthenticator,
  createHarnessNodeDirectory,
  createHarnessRead,
  createHarnessService,
} from "./components/harness/index.ts";
import { createToolRead, createToolService } from "./components/tool/index.ts";
import {
  createSkillDraftService,
  createSkillImportService,
  createSkillPackageSource,
  createSkillRead,
  createSkillSlugReader,
} from "./components/skill/index.ts";
import { createInstanceService } from "./components/instance/index.ts";
import { createClientWorkspaceService } from "./components/client-workspace/index.ts";
import { createScheduler } from "./components/scheduler/index.ts";
import { createRunReferenceReader, createRunService } from "./components/run/index.ts";
import {
  createPredefinedTaskReferenceReader,
  createPredefinedTaskService,
} from "./components/predefined-task/index.ts";
import { createTriggerService } from "./components/trigger/index.ts";
import { createObservabilityClient } from "./components/observability-client/index.ts";
import { createExecutorBackend } from "./executor-backend.ts";
import {
  createExpertRead,
  createExpertService,
} from "./components/expert/index.ts";
import {
  createWorkflowRead,
  createWorkflowService,
} from "./components/workflow/index.ts";
import { createCatalog } from "./components/catalog/index.ts";
import { createWorkflowBundleService } from "./components/bundle/index.ts";
import { createApiDocs, createHttpApp } from "./components/http-gateway/index.ts";
import type { ReferenceGuard } from "./core/kernel/index.ts";

const config = await loadConfig();
if (config.executorAuth === "off") {
  console.warn(
    "执行面鉴权已关闭（EXECUTOR_AUTH=off）：允许 X-Client-Id 自注册，仅限开发期；暴露到非 loopback 前必须设 EXECUTOR_AUTH=on",
  );
}

await ensureDatabase(config.databaseUrl);
const db = createDb(config.databaseUrl);
const migrator = createMigrator({
  db,
  directory: join(process.cwd(), "db", "migrations"),
});
const migration = await migrator.up();
if (migration.applied.length > 0) {
  console.log(`已应用迁移：${migration.applied.join(", ")}`);
}

const harnessRead = createHarnessRead({ db });
const toolRead = createToolRead({ db });
const skillStore = createFileStore(config.skillStorageRoot);
const skillRead = createSkillRead(db, skillStore);
const skillSlugReader = createSkillSlugReader({ db });
const expertRead = createExpertRead({ db });
const workflowRead = createWorkflowRead({ db });
const observabilityDirectory = createObservabilityDirectory();
const clientObservability = createObservabilityClient({
  directory: observabilityDirectory,
  credentials: harnessRead,
  proxies: harnessRead,
});
const instanceService = createInstanceService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
});
const skillPackageSource = createSkillPackageSource({ db, store: skillStore });
const scheduler = createScheduler({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  instance: instanceService,
  packages: skillPackageSource,
  node: createHarnessNodeDirectory(harnessRead),
  maxAttempts: config.taskMaxAttempts,
  retryDelayMs: config.taskRetryDelayMs,
});
const clientWorkspaceService = createClientWorkspaceService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  actor: config.actor,
  harnessRead,
  presence: scheduler,
  clientFiles: clientObservability,
});

const archiveStore = createFileStore(config.archiveRoot);
const runService = createRunService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  fileStore: archiveStore,
  workflowRead,
  expertRead,
  harnessRead,
  instance: instanceService,
  scheduler,
  clientFiles: clientObservability,
  clientSessions: clientObservability,
  defaultTimeoutMs: config.runDefaultTimeoutMs,
  maxNodeVisits: config.runMaxNodeVisits,
  maxInputFiles: config.runMaxInputFiles,
  maxInputFileBytes: config.runMaxInputFileBytes,
  maxInputBytes: config.runMaxInputBytes,
});
await runService.resumePending();
const predefinedTaskReferences = createPredefinedTaskReferenceReader({ db });
const triggerService = createTriggerService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  references: predefinedTaskReferences,
  actor: config.actor,
  onError: (error) => console.error("[trigger] 定时处理失败", error),
});
const predefinedTaskService = createPredefinedTaskService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  actor: config.actor,
  trigger: triggerService,
  run: runService,
  workflowRead,
  harnessRead,
  onError: (error) => console.error("[predefined-task] 定时处理失败", error),
});
const executorAuthenticator = createHarnessAuthenticator({ db });

const executorBackend = createExecutorBackend({
  scheduler,
  packages: skillPackageSource,
  authenticator: executorAuthenticator,
  run: runService,
  observabilityDirectory,
});

const catalog = createCatalog({
  harnessRead,
  presence: scheduler,
  toolRead,
  skillRead,
  expertRead,
  workflowRead,
});

// 定义侧引用由 catalog 提供；活跃 run 与预定义任务引用由组合根合成删除前的 guard。
const runReferences = createRunReferenceReader({ db });
const guard: ReferenceGuard = {
  async check(owner, id) {
    const definitionReferences = await catalog.check(owner, id);
    if (owner === "workflow" || owner === "harness" || owner === "expert") {
      const references = [...definitionReferences, ...(await runReferences.active(owner, id))];
      if (owner === "workflow" || owner === "harness") {
        references.push(...(await predefinedTaskReferences.active(owner, id)));
      }
      return references;
    }
    return definitionReferences;
  },
};

const harnessService = createHarnessService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  guard,
  actor: config.actor,
});
const toolService = createToolService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  guard,
  actor: config.actor,
});
const skillDraftService = createSkillDraftService({
  db,
  store: skillStore,
  clock: systemClock,
  ids: uuidv7Ids,
  guard,
  draftTtlHours: config.skillDraftTtlHours,
  actor: config.actor,
});
const expertService = createExpertService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  actor: config.actor,
  guard,
  skillSlugs: skillSlugReader,
});
const workflowService = createWorkflowService({
  db,
  clock: systemClock,
  ids: uuidv7Ids,
  actor: config.actor,
  expertStatus: expertRead,
  guard,
});
const skillImportService = createSkillImportService({
  db,
  store: skillStore,
  clock: systemClock,
  ids: uuidv7Ids,
  actor: config.actor,
});
const bundleService = createWorkflowBundleService({
  workflow: workflowService,
  experts: expertRead,
  expertService,
  skills: skillRead,
  skillImport: skillImportService,
  clock: systemClock,
  actor: config.actor,
});

const health = createHealth(db);

const docs = await createApiDocs({
  assetsDirectory: join(
    process.cwd(),
    "src",
    "components",
    "http-gateway",
    "docs-assets",
  ),
});

const app = createHttpApp({
  catalog,
  backend: executorBackend,
  executorAuth: config.executorAuth,
  executorEnroll: async (clientId, address) => {
    const node = await harnessService.ensureNode(clientId, { address });
    if (node.created) {
      console.log(`执行面自动登记节点：clientId=${clientId}（X-Client-Id，EXECUTOR_AUTH=off）`);
    }
  },
  runService,
  clientWorkspaceService,
  triggerService,
  predefinedTaskService,
  harnessService,
  toolService,
  skillDraftService,
  skillImportService,
  expertService,
  workflowService,
  bundleService,
  health,
  actor: config.actor,
  docs,
});

await triggerService.start();
await predefinedTaskService.start();

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: app,
});

console.log(`AgentFlow B1+B3 编排服务已启动：http://${config.host}:${server.port}`);
console.log(`API 文档：http://${config.host}:${server.port}/docs`);

async function shutdown(): Promise<void> {
  server.stop();
  triggerService.stop();
  predefinedTaskService.stop();
  await db.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
