import type {
  ClientImageFile,
  ClientWorkspaceDirectoryListing,
  ClientWorkspaceFileContent,
} from "../../core/kernel/index.ts";

/** 编排侧登记的一个客户端工作区：clientId + 名称 + 绝对路径。 */
export type Workspace = {
  id: string;
  clientId: string;
  name: string;
  path: string;
  createdAt: string;
  createdBy: string | null;
};

export type RegisterWorkspace = {
  clientId: string;
  name: string;
  path: string;
  actor?: string;
};

export type UnregisterWorkspace = {
  clientId: string;
  workspaceId: string;
};

/** 工作区图片原始字节；路径回显请求的绝对路径，名称取最后一段。 */
export type WorkspaceFileRaw = ClientImageFile & {
  path: string;
  name: string;
};

export type ClientWorkspaceService = {
  /** 读：该 client 已登记的工作区；client 未绑定 Harness 时 404。 */
  list(clientId: string): Promise<Workspace[]>;
  /** 写：登记；只校验形状与唯一性，不调用 client、不检查目录存在。 */
  register(input: RegisterWorkspace): Promise<Workspace>;
  /** 写：解除登记；只删记录，不删目录。 */
  unregister(input: UnregisterWorkspace): Promise<void>;
  /** client 文件面：列目录；path 省略时由 client 返回 home。 */
  listDirectory(input: {
    clientId: string;
    path?: string;
  }): Promise<ClientWorkspaceDirectoryListing>;
  /** client 文件面：读文本；不落盘内容。 */
  readFile(input: {
    clientId: string;
    path: string;
  }): Promise<ClientWorkspaceFileContent>;
  /** client 文件面：读图片原始字节；不落盘内容。 */
  readFileRaw(input: {
    clientId: string;
    path: string;
  }): Promise<WorkspaceFileRaw>;
  /** client 文件面：建一级空目录；不递归、不覆盖。 */
  createDirectory(input: {
    clientId: string;
    path: string;
  }): Promise<{ path: string }>;
};
