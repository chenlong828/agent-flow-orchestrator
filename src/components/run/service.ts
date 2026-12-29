import type { RunService } from "./types.ts";
import type { RunDeps } from "./deps.ts";
import { createAdvance } from "./advance.ts";
import { createArtifacts } from "./artifacts.ts";
import { createCommands } from "./commands.ts";
import { createQueries } from "./queries.ts";
import { createResultHandler } from "./results.ts";
import { createRuntime } from "./runtime.ts";
import { createClientObservabilityQueries } from "./client-observability.ts";
import { createStatsQueries } from "./stats-queries.ts";

/** `CMP-run-orchestrator` 服务门面：推进、结算、命令、查询与制品。 */
export function createRunService(deps: RunDeps): RunService {
  const runtime = createRuntime(deps);
  const queries = createQueries(runtime);
  const commands = createCommands(runtime, queries);
  const artifacts = createArtifacts(runtime);
  const clientObservability = createClientObservabilityQueries(runtime);
  const statsQueries = createStatsQueries(runtime);

  return {
    start: commands.start,
    stageInput: commands.stageInput,
    deleteStagedInput: commands.deleteStagedInput,
    listInputs: runtime.listInputs,
    readInput: runtime.readInput,
    listExecutorInputs: runtime.listExecutorInputs,
    readExecutorInput: runtime.readExecutorInput,
    advance: createAdvance(runtime),
    handleTaskResult: createResultHandler(runtime),
    attachSessionLog: artifacts.attachSessionLog,
    storeArchive: artifacts.storeArchive,
    archiveRequestsFor: artifacts.archiveRequestsFor,
    ackArchived: artifacts.ackArchived,
    decide: commands.decide,
    resumeNode: commands.resumeNode,
    cancel: commands.cancel,
    get: queries.get,
    listNodePrompts: queries.listNodePrompts,
    list: queries.list,
    setVisibility: commands.setVisibility,
    readSessionLog: artifacts.readSessionLog,
    resumePending: queries.resumePending,
    listFiles: clientObservability.listFiles,
    readFile: clientObservability.readFile,
    readFileRaw: clientObservability.readFileRaw,
    getSession: clientObservability.getSession,
    listSessionEvents: clientObservability.listSessionEvents,
    openSessionEvents: clientObservability.openSessionEvents,
    openSessionRaw: clientObservability.openSessionRaw,
    listNodeSubagents: clientObservability.listNodeSubagents,
    getNodeSubagent: clientObservability.getNodeSubagent,
    runIdForTask: clientObservability.runIdForTask,
    getDashboardStats: statsQueries.getDashboardStats,
  };
}
