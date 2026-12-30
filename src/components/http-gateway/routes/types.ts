import type { CatalogRead } from "../../catalog/index.ts";
import type { ClientWorkspaceService } from "../../client-workspace/index.ts";
import type { WorkflowBundleService } from "../../bundle/index.ts";
import type { ExpertService } from "../../expert/index.ts";
import type { HarnessService } from "../../harness/index.ts";
import type { RunService } from "../../run/index.ts";
import type { PredefinedTaskService } from "../../predefined-task/index.ts";
import type { SkillDraftService, SkillImportService } from "../../skill/contract.ts";
import type { ToolService } from "../../tool/index.ts";
import type { TriggerService } from "../../trigger/index.ts";
import type { WorkflowService } from "../../workflow/index.ts";

export type RouteDeps = {
  catalog: CatalogRead;
  harnessService: HarnessService;
  toolService: ToolService;
  skillDraftService: SkillDraftService;
  skillImportService: SkillImportService;
  expertService: ExpertService;
  workflowService: WorkflowService;
  bundleService: WorkflowBundleService;
  runService?: RunService;
  clientWorkspaceService?: ClientWorkspaceService;
  triggerService?: TriggerService;
  predefinedTaskService?: PredefinedTaskService;
  actor: string;
};

export type RouteContext = {
  request: Request;
  url: URL;
  path: string;
  segments: string[];
  deps: RouteDeps;
};
