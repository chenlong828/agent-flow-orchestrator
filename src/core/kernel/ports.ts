import type { PreviewImageMediaType } from "./preview-image.ts";

export type Clock = {
  now(): Date;
};

export type IdGenerator = {
  next(): string;
};

/** 可被引用的资产类型；删除前由领域服务通过 ReferenceGuard 检查。 */
export type ReferenceOwner = "harness" | "tool" | "skill" | "expert" | "workflow";

export type Reference = {
  type: "tool" | "expert" | "workflow" | "run" | "predefined_task" | "trigger";
  id: string;
  name: string;
};

/** 历史 run 的活跃引用；由 CMP-run-orchestrator 实现，组合根与 catalog 的引用合并。 */
export type RunReferenceOwner = "workflow" | "harness" | "expert";

export type RunReferenceReader = {
  /** 仍处于 created/running/waiting_confirm/waiting_resume 的 run；终态不返回。 */
  active(owner: RunReferenceOwner, id: string): Promise<Reference[]>;
};

/** 预定义任务引用的来源类型；触发器不属于资产 ReferenceOwner，单独列出。 */
export type PredefinedTaskReferenceOwner = "workflow" | "harness" | "trigger";

/** 预定义任务引用读取；由 CMP-predefined-task 实现，供删除保护合并来源。 */
export type PredefinedTaskReferenceReader = {
  /** workflow/harness 返回引用它的预定义任务；trigger 返回该触发器绑定的任务（含停用绑定）。 */
  active(owner: PredefinedTaskReferenceOwner, id: string): Promise<Reference[]>;
};

/** 只读专家可用性查询；由专家组件实现，供工作流校验不跨组件读表。 */
export type ExpertStatusReader = {
  statuses(expertIds: string[]): Promise<Record<string, boolean>>;
};

/** 只读技能系统标识查询；由技能组件实现，供专家装配校验 DSH 技能名不重复。 */
export type SkillSlugReader = {
  /** 返回已存在技能的 `id → slug`；未知 id 不出现在结果中。 */
  slugsFor(skillIds: string[]): Promise<Record<string, string>>;
};

/** 执行节点目录：client 节点是否可接任务。由 CMP-harness 实现，组合根注入 scheduler。 */
export type NodeDirectory = {
  /** 节点存在、已绑定 clientId 且 enabled；未知 clientId 返回 false。 */
  isDispatchable(clientId: string): Promise<boolean>;
  /** 已绑定且 enabled 的 clientId；启动交集校验与排障用。 */
  listClientIds(): Promise<string[]>;
};

/** 执行面 Bearer 凭据解析：token → clientId。由 CMP-harness 实现，执行端端点使用。 */
export type ExecutorAuthenticator = {
  /** 未知 token 或未绑定节点返回 null；不区分「凭据不存在」与「节点已解绑」。 */
  resolveClientId(token: string): Promise<string | null>;
};

/** 不可变技能包引用；`packageId` 与内容一一对应，由 CMP-skill 发放。 */
export type SkillPackageRef = {
  packageId: string;
  skillId: string;
  name: string;
  version: string;
  /** 包字节的 sha256 十六进制（不带前缀）。 */
  digest: string;
  sizeBytes: number;
  /** HTTP ETag 值，含引号。 */
  etag: string;
};

/** 执行面制品端口：由 CMP-skill 实现，组合根注入 scheduler 与 http-gateway。 */
export type SkillPackageSource = {
  /** 入队冻结：取 Skill 当前包的不可变引用。 */
  currentForSkill(skillId: string): Promise<SkillPackageRef>;
  /** P-03 解析：未知或已下架返回 null。 */
  describe(packageId: string): Promise<SkillPackageRef | null>;
  /** P-03 取流：包缺失/损坏抛 PackageUnavailableError。 */
  open(packageId: string): Promise<{ ref: SkillPackageRef; data: Uint8Array }>;
};

/** 引用检查端口，由 catalog 实现，组合根注入领域删除服务。 */
export type ReferenceGuard = {
  check(owner: ReferenceOwner, id: string): Promise<Reference[]>;
};

/** 文件内容；写路径可传内存块或流。 */
export type FileData = Uint8Array | ReadableStream<Uint8Array>;

export type FileStat = {
  /** 相对存储根的 POSIX 键。 */
  key: string;
  /** 字节数。 */
  size: number;
  modifiedAt: Date;
};

/** 文件存储端口，由 platform 实现；业务组件不直接使用 Bun 文件 API。 */
export type FileStore = {
  put(key: string, data: FileData): Promise<void>;
  get(key: string): Promise<ReadableStream<Uint8Array>>;
  head(key: string): Promise<FileStat | null>;
  list(prefix: string): Promise<FileStat[]>;
  delete(key: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
};

/** client 观测面根：task-space 或 workspace。 */
export type ClientRunFileRoot = "task-space" | "workspace";

export type ClientRunFileEntry = {
  name: string;
  type: "file" | "dir" | "symlink" | "other";
  sizeBytes: number | null;
  modifiedAt: string;
};

export type ClientRunFileListing = {
  entries: ClientRunFileEntry[];
  truncated: boolean;
};

export type ClientRunFileContent = {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  content: string | null;
  encoding: "utf-8" | null;
  binary: boolean;
  truncated: boolean;
};

/** 预览图片原始字节；流在适配器校验响应头后透传，不转成字符串。 */
export type ClientImageFile = {
  stream: ReadableStream<Uint8Array>;
  sizeBytes: number;
  mediaType: PreviewImageMediaType;
};

export type ClientSessionArchive = {
  status: string;
  sizeBytes: number | null;
  sha256: string | null;
};

export type ClientSessionView = {
  sessionId: string;
  attemptId?: string;
  instanceId: string;
  nodeId: string;
  runId?: string;
  cwd: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  eventCount: number;
  archive: ClientSessionArchive;
};

export type ClientSessionEvent = {
  seq: number;
  ts: string;
  sessionId?: string;
  attemptId?: string;
  kind: string;
  event: string;
  message?: string;
  data?: Record<string, unknown>;
};

export type ClientSessionEventPage = {
  items: ClientSessionEvent[];
  nextCursor?: string;
  truncatedBefore?: number;
};

export type ClientSubagentMode = "continuable" | "one-shot" | "external" | "unknown";
export type ClientSubagentState =
  | "active"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "unknown";
export type ClientSubagentEndReason =
  | "completed"
  | "error"
  | "aborted"
  | "max-tokens"
  | "blocked"
  | "interrupted"
  | "forked"
  | "refusal"
  | "unknown"
  | null;
export type ClientSubagentAvailability =
  | "available"
  | "external"
  | "missing"
  | "corrupt"
  | "unsupported";

/** client O-13 列表项；只含不透明 subagentRef 与产品白名单字段。 */
export type ClientSubagentSummary = {
  subagentRef: string;
  name: string | null;
  label: string | null;
  mode: ClientSubagentMode;
  provider: string | null;
  agentProvider: string | null;
  agentModel: string | null;
  reasoningEffort: string | null;
  state: ClientSubagentState;
  endReason: ClientSubagentEndReason;
  availability: ClientSubagentAvailability;
  depth: number;
  path: string[];
  parentRef: string | null;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastEventAt: string | null;
  turnCount: number;
};

export type ClientSubagentUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
};

export type ClientSubagentOutput = {
  text: string;
  truncated: boolean;
  originalBytes: number;
};

export type ClientSubagentError = {
  kind: string;
  code: string | null;
  message: string | null;
  truncated: boolean;
  originalBytes: number | null;
};

export type ClientSubagentTool = {
  name?: string;
  status?: "in_progress" | "completed" | "failed";
  input?: unknown;
  output?: string;
};

export type ClientSubagentEventError = {
  code?: string;
  message?: string;
  truncated?: boolean;
  originalBytes?: number;
};

export type ClientSubagentEvent = {
  seq: number;
  ts: string;
  kind: "message" | "thought" | "tool_call" | "tool_result" | "usage" | "phase" | "error" | "other";
  event:
    | "agent_message_chunk"
    | "agent_thought_chunk"
    | "user_message"
    | "tool_call"
    | "tool_call_update"
    | "usage_update"
    | "turn_start"
    | "turn_end"
    | "assistant_attempt";
  message: string;
  toolCallId?: string;
  tool?: ClientSubagentTool;
  usage?: ClientSubagentUsage;
  stopReason?: string;
  error?: ClientSubagentEventError;
  data?: { turn?: number; step?: number };
  truncated?: boolean;
  originalBytes?: number;
};

export type ClientSubagentEventPage = {
  items: ClientSubagentEvent[];
  nextCursor?: string;
};

export type ClientSubagentList = {
  items: ClientSubagentSummary[];
  nextCursor?: string;
  truncated: boolean;
};

export type ClientSubagentDetail = {
  subagent: ClientSubagentSummary;
  output: ClientSubagentOutput | null;
  error: ClientSubagentError | null;
  usage: ClientSubagentUsage | null;
  eventCount: number;
  eventsTruncated: boolean;
  events: ClientSubagentEventPage;
};

export type ClientStream = {
  stream: ReadableStream<Uint8Array>;
  sizeBytes: number;
  sha256: string;
  etag?: string;
};

/** client 工作区文件接口的目录条目。 */
export type ClientWorkspaceFileEntry = {
  name: string;
  type: "file" | "dir" | "symlink" | "other";
  sizeBytes: number | null;
  modifiedAt: string;
};

/** client 工作区目录列表；`home` 是运行用户的 home，`path` 是本次列出的绝对路径。 */
export type ClientWorkspaceDirectoryListing = {
  home: string;
  path: string;
  entries: ClientWorkspaceFileEntry[];
  truncated: boolean;
};

/** client 工作区文本文件内容；二进制或超限时 content=null / truncated。 */
export type ClientWorkspaceFileContent = {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  content: string | null;
  encoding: "utf-8" | null;
  binary: boolean;
  truncated: boolean;
};

/**
 * client 工作区文件端口：任意绝对路径的只读浏览与一级目录创建。
 * 由 CMP-observability-client 实现并注入工作区组件；`readWorkspaceFile` 避免与 run 的 `readFile` 冲突。
 */
export type ClientWorkspaceFiles = {
  listDirectory(input: {
    clientId: string;
    path?: string;
  }): Promise<ClientWorkspaceDirectoryListing>;
  readWorkspaceFile(input: {
    clientId: string;
    path: string;
  }): Promise<ClientWorkspaceFileContent>;
  readWorkspaceFileRaw(input: {
    clientId: string;
    path: string;
  }): Promise<ClientImageFile>;
  createDirectory(input: {
    clientId: string;
    path: string;
  }): Promise<{ path: string }>;
};

/** client 运行文件只读端口；由 CMP-observability-client 实现并注入 run。 */
export type ClientRunFiles = {
  listFiles(input: {
    clientId: string;
    runId: string;
    root: ClientRunFileRoot;
    path: string;
  }): Promise<ClientRunFileListing>;
  readFile(input: {
    clientId: string;
    runId: string;
    root: ClientRunFileRoot;
    path: string;
  }): Promise<ClientRunFileContent>;
  readFileRaw(input: {
    clientId: string;
    runId: string;
    root: ClientRunFileRoot;
    path: string;
  }): Promise<ClientImageFile>;
};

/** client session 只读端口；O-06/O-07/O-08/O-11。 */
export type ClientSessionObservability = {
  /** 运行中节点尚无 run_node.session_id 时，用 client O-02 按 run/node/task 反查 session；不暴露 attempt。 */
  findSession(input: { clientId: string; runId: string; nodeId: string; taskId: string }): Promise<string | null>;
  getSession(input: { clientId: string; sessionId: string }): Promise<ClientSessionView>;
  listEvents(input: {
    clientId: string;
    sessionId: string;
    cursor?: string;
    limit?: number;
  }): Promise<ClientSessionEventPage>;
  openEvents(input: {
    clientId: string;
    sessionId: string;
    lastEventId?: string;
  }): Promise<ReadableStream<Uint8Array>>;
  openRaw(input: { clientId: string; sessionId: string }): Promise<ClientStream>;
  /** 代理 client O-13：某根 session 的子代理列表（含递归后代，可按 visit 窗口/游标过滤）。 */
  listSubagents(input: {
    clientId: string;
    sessionId: string;
    createdAfter?: string;
    createdBefore?: string;
    cursor?: string;
    limit?: number;
  }): Promise<ClientSubagentList>;
  /** 代理 client O-14：某子代理详情与归一事件分页。 */
  getSubagent(input: {
    clientId: string;
    sessionId: string;
    subagentRef: string;
    createdAfter?: string;
    createdBefore?: string;
    cursor?: string;
    limit?: number;
  }): Promise<ClientSubagentDetail>;
};

/** client 观测面地址目录；由 platform 实现，网关写、适配器读。 */
export type ObservabilityTarget = { url: string };

export type ObservabilityDirectory = {
  register(clientId: string, url: string): void;
  resolve(clientId: string): ObservabilityTarget | null;
};

/** client → orchestrator 的观测面 Bearer 凭据读取；由 harness 实现。 */
export type ClientCredentialReader = {
  clientToken(clientId: string): Promise<string | null>;
};

/** Harness 可选代理协议：SOCKS5 或 HTTP 代理。 */
export type ClientProxyType = "socks5" | "http";

/** 按 Harness 解析出的代理运行期配置；含原始口令，仅供观测面适配器出站连接，不进 API DTO/日志。 */
export type ClientProxyConfig = {
  type: ClientProxyType;
  host: string;
  port: number;
  username: string | null;
  password: string | null;
};

/** 代理传输层失败阶段；与 `af-client` 同构。 */
export type ClientProxyErrorStage =
  | "proxy_unreachable"
  | "proxy_auth_failed"
  | "proxy_connect_failed"
  | "proxy_protocol_error";

/** 按 clientId 读取 Harness 当前代理配置；未绑定/未配置返回 null。由 harness 实现。 */
export type ClientProxyReader = {
  clientProxy(clientId: string): Promise<ClientProxyConfig | null>;
};
