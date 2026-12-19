export type {
  ClientWorkspaceDirectoryListing,
  ClientWorkspaceFileContent,
} from "../../core/kernel/index.ts";
export type {
  ClientWorkspaceService,
  RegisterWorkspace,
  UnregisterWorkspace,
  Workspace,
} from "./types.ts";
export { createClientWorkspaceService } from "./service.ts";
export type { ClientWorkspaceDeps } from "./service.ts";
