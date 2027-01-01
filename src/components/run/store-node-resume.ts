import type { Db } from "../../core/platform/index.ts";
import type { RunInterruptKind } from "../scheduler/index.ts";

export type WaitingResumeWrite = {
  runId: string;
  nodeId: string;
  visit: number;
  message: string;
  error: { code: string; message: string };
  sessionId: string | null;
  interruptKind: RunInterruptKind;
  now: Date;
};

export type ResumedWrite = {
  runId: string;
  nodeId: string;
  visit: number;
  now: Date;
};

export type QueuedResumeWrite = {
  runId: string;
  nodeId: string;
  visit: number;
  resumePrompt: string | null;
  now: Date;
};

export type RevertConfirmWrite = {
  runId: string;
  nodeId: string;
  visit: number;
  now: Date;
};

export type SessionWrite = {
  runId: string;
  nodeId: string;
  visit: number;
  sessionId: string;
  now: Date;
};

/** 超时等待与人工续跑对 run_node 的写入。 */
export function createNodeResumeWrites() {
  return {
    async setNodeWaitingResume(tx: Db, input: WaitingResumeWrite): Promise<void> {
      await tx.query(
        `update run_node
            set state = 'waiting_resume', verdict = null, message = $4, error = $5::jsonb,
                session_id = coalesce($6, session_id), finished_at = null,
                interrupt_kind = $8, resume_prompt = null, pending_answer = null, updated_at = $7
          where run_id = $1 and node_id = $2 and visit = $3`,
        [
          input.runId,
          input.nodeId,
          input.visit,
          input.message,
          input.error,
          input.sessionId,
          input.now,
          input.interruptKind,
        ],
      );
    },

    async setNodeResumed(tx: Db, input: ResumedWrite): Promise<void> {
      await tx.query(
        `update run_node
            set state = 'dispatched', verdict = null, message = null, error = null,
                finished_at = null, dispatched_at = $4, updated_at = $4
          where run_id = $1 and node_id = $2 and visit = $3`,
        [input.runId, input.nodeId, input.visit, input.now],
      );
    },

    async setNodeQueuedForResume(tx: Db, input: QueuedResumeWrite): Promise<void> {
      await tx.query(
        `update run_node
            set state = 'queued', verdict = null, message = null, error = null,
                finished_at = null, dispatched_at = null, pending_answer = null,
                resume_prompt = $5, updated_at = $4
          where run_id = $1 and node_id = $2 and visit = $3`,
        [input.runId, input.nodeId, input.visit, input.now, input.resumePrompt],
      );
    },

    /** 暂停排队确认答复窗口：退回 waiting_confirm，保留确认问题/verdict 与会话，丢弃待派发答复。 */
    async revertNodeToWaitingConfirm(tx: Db, input: RevertConfirmWrite): Promise<void> {
      await tx.query(
        `update run_node
            set state = 'waiting_confirm', pending_answer = null, dispatched_at = null,
                interrupt_kind = null, resume_prompt = null, updated_at = $4
          where run_id = $1 and node_id = $2 and visit = $3`,
        [input.runId, input.nodeId, input.visit, input.now],
      );
    },

    /** 仅补写缺失 sessionId（人工暂停后迟到 cancelled 结果携带 session 时使用）。 */
    async setNodeSessionId(tx: Db, input: SessionWrite): Promise<void> {
      await tx.query(
        `update run_node
            set session_id = coalesce(session_id, $4), updated_at = $5
          where run_id = $1 and node_id = $2 and visit = $3`,
        [input.runId, input.nodeId, input.visit, input.sessionId, input.now],
      );
    },
  };
}
