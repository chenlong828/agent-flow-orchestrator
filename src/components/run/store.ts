import { createArchiveStore } from "./store-archive.ts";
import { createInputStore } from "./store-input.ts";
import { createLogStore } from "./store-log.ts";
import { createNodeReads } from "./store-node-read.ts";
import { createNodeResumeWrites } from "./store-node-resume.ts";
import { createNodeAnswerWrites, createNodeWrites } from "./store-node-write.ts";
import { createRunReads } from "./store-run-read.ts";
import { createRunWrites } from "./store-run-write.ts";

export { normalizeInterruptKind, toNodeView, toRunSummary } from "./store-view.ts";
export type { NewArtifactRow, NewNodeRow, NewRunRow } from "./store-types.ts";

/** `CMP-run-orchestrator` 的存储门面：run / node / 制品与归档的写入口，按领域拆到兄弟模块。 */
export function createRunStore() {
  return {
    ...createRunReads(),
    ...createRunWrites(),
    ...createNodeReads(),
    ...createNodeWrites(),
    ...createNodeAnswerWrites(),
    ...createNodeResumeWrites(),
    ...createLogStore(),
    ...createArchiveStore(),
    ...createInputStore(),
  };
}

export type RunStore = ReturnType<typeof createRunStore>;
