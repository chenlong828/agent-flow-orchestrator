/** `executor-http-v2` §3 的常量；不通过配置协商，调度器与网关共用同一来源。 */
export const EXECUTOR_PROTOCOL_VERSION = 3;
export const POLL_HOLD_MS = 30000;
export const MAX_TASKS_PER_POLL = 10;
export const CLIENT_SILENT_MS = 120000;
export const RESULT_GRACE_MS = 60000;
/** 取消请求后等待 client 回报的上界；超过后调度器自行结算 cancelled。 */
export const CANCEL_SETTLE_MS = 60000;
export const MAX_RESULT_BYTES = 262144;
export const MAX_PROMPT_BYTES = 1048576;
export const MAX_SESSION_LOG_BYTES = 67108864;
export const MAX_ARCHIVE_BYTES = 536870912;
export const MAX_ARCHIVE_ENTRIES = 100000;
export const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 2147483648;
