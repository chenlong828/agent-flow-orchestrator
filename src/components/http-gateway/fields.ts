export const HARNESS_WRITE_FIELDS = [
  "name",
  "kind",
  "address",
  "accessMode",
  "description",
  "concurrencyMax",
  "queuePolicy",
  "tags",
  "proxy",
] as const;
export const HARNESS_CREATE_FIELDS = [...HARNESS_WRITE_FIELDS, "enabled"] as const;
export const HARNESS_CLIENT_FIELDS = ["clientId", "token"] as const;
export const TOOL_WRITE_FIELDS = [
  "name",
  "kind",
  "invocation",
  "description",
  "harnessId",
  "timeoutMs",
  "params",
] as const;
export const SKILL_SAVE_FIELDS = [
  "name",
  "slug",
  "categoryCode",
  "description",
  "tags",
  "body",
] as const;
export const EXPERT_WRITE_FIELDS = ["name", "color", "role", "persona", "duty"] as const;
export const EXPERT_CREATE_FIELDS = [...EXPERT_WRITE_FIELDS, "enabled", "skillIds"] as const;
export const EXPERT_PATCH_FIELDS = [...EXPERT_WRITE_FIELDS, "skillIds"] as const;
export const HARNESS_SORT = {
  "name:asc": "name",
  "name:desc": "-name",
  "updatedAt:asc": "updatedAt",
  "updatedAt:desc": "-updatedAt",
} as const;
export const TOOL_SORT = HARNESS_SORT;
export const SKILL_SORT = {
  ...HARNESS_SORT,
  "version:asc": "version",
  "version:desc": "-version",
} as const;
export const EXPERT_SORT = HARNESS_SORT;
export const WORKFLOW_WRITE_FIELDS = ["name", "type", "description"] as const;
export const WORKFLOW_CREATE_FIELDS = [...WORKFLOW_WRITE_FIELDS, "graph"] as const;
export const WORKFLOW_COPY_FIELDS = ["name"] as const;
export const WORKFLOW_GRAPH_FIELDS = ["graph"] as const;
export const WORKFLOW_IMPORT_FIELDS = [
  "dslVersion",
  "metadata",
  "stages",
  "nodes",
  "edges",
  "layout",
] as const;
export const RUN_START_FIELDS = ["harnessId", "workspacePath", "intentMarkdown", "autoConfirm", "inputs"] as const;
export const RUN_DECISION_FIELDS = ["decision", "comment"] as const;
export const RUN_VISIBILITY_FIELDS = ["runIds", "hidden"] as const;
export const RUN_CANCEL_FIELDS = ["mode"] as const;
export const RUN_RESUME_FIELDS = ["prompt"] as const;
export const WORKSPACE_REGISTER_FIELDS = ["name", "path"] as const;
export const WORKSPACE_DIRECTORY_FIELDS = ["path"] as const;
export const TRIGGER_CREATE_FIELDS = ["name", "type", "config", "enabled"] as const;
export const TRIGGER_UPDATE_FIELDS = ["name", "config"] as const;
export const PREDEFINED_TASK_CREATE_FIELDS = [
  "name",
  "workflowId",
  "harnessId",
  "workspacePath",
  "intentTemplate",
] as const;
export const PREDEFINED_TASK_UPDATE_FIELDS = [
  "name",
  "workflowId",
  "harnessId",
  "workspacePath",
  "intentTemplate",
] as const;
export const TRIGGER_TASK_CREATE_FIELDS = ["predefinedTaskId", "enabled"] as const;
export const TRIGGER_TASK_EXECUTE_FIELDS = ["macroTime"] as const;
export const WORKFLOW_SORT = HARNESS_SORT;
