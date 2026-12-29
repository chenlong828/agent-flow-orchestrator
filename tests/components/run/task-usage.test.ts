import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import {
  createRunFixture,
  EXECUTOR_PROTOCOL,
  getRun,
  nextTask,
  reportTask,
  startRun,
  uploadSessionLog,
  type RunFixture,
} from "../../helpers/run.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

let ctx: TestContext;

beforeEach(async () => {
  await resetBusinessData();
  ctx = await createTestContext();
});

afterAll(async () => {
  await closeTestDb();
});

function graphLinear(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "执行" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId },
      { id: "n3", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
    ],
  };
}

async function fixtureAndRun(
  workspacePath: string,
): Promise<{ fixture: RunFixture; runId: string }> {
  const fixture = await createRunFixture(ctx, graphLinear);
  const started = await startRun(ctx, fixture, { workspacePath });
  expect(started.status).toBe(201);
  return { fixture, runId: started.body.runId as string };
}

type UsageRow = {
  attempt: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
};

async function usageRows(taskId: string): Promise<UsageRow[]> {
  const rows = await ctx.db.query<{
    attempt: number;
    input_tokens: number | string | bigint;
    output_tokens: number | string | bigint;
    cache_read_tokens: number | string | bigint;
    cache_write_tokens: number | string | bigint;
    total_tokens: number | string | bigint;
  }>(
    `select attempt, input_tokens, output_tokens, cache_read_tokens,
            cache_write_tokens, total_tokens
       from task_usage where task_id = $1 order by attempt`,
    [taskId],
  );
  return rows.map((row) => ({
    attempt: row.attempt,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cacheReadTokens: Number(row.cache_read_tokens),
    cacheWriteTokens: Number(row.cache_write_tokens),
    totalTokens: Number(row.total_tokens),
  }));
}

describe("运行结果结算写入 token 用量（REQ-0104）", () => {
  test("TC-RUN-USAGE-001 handleTaskResult 落库新可选字段；重复上报不重复累计且不改变推进", async () => {
    const { fixture, runId } = await fixtureAndRun("/work/run-usage-success");
    const first = await nextTask(ctx, fixture.token);
    expect(first).not.toBeNull();
    const task = first!;
    expect((await uploadSessionLog(ctx, fixture.token, task.taskId, task.attempt)).status).toBe(200);

    const usage = {
      inputTokens: 120,
      outputTokens: 45,
      cacheReadTokens: 600,
      cacheWriteTokens: 30,
      totalTokens: 795,
    };
    const reported = await reportTask(ctx, fixture.token, task, "succeeded", "完成", {
      sessionId: `session-${task.taskId}`,
      usage,
    });
    expect(reported.status).toBe(200);
    expect(reported.body).toEqual({ taskId: task.taskId, accepted: true });
    expect(await usageRows(task.taskId)).toEqual([{ attempt: 1, ...usage }]);

    const duplicate = await reportTask(ctx, fixture.token, task, "succeeded", "重复", {
      sessionId: `session-${task.taskId}`,
      usage: { inputTokens: 999, outputTokens: 999, totalTokens: 1998 },
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toEqual({ taskId: task.taskId, accepted: false });
    expect(await usageRows(task.taskId)).toEqual([{ attempt: 1, ...usage }]);

    const second = await nextTask(ctx, fixture.token);
    expect(second).not.toBeNull();
    expect(second!.nodeId).toBe("n2");
    expect((await uploadSessionLog(ctx, fixture.token, second!.taskId, second!.attempt)).status).toBe(200);
    expect(
      (await reportTask(ctx, fixture.token, second!, "succeeded", "实现完成", {
        sessionId: `session-${second!.taskId}`,
      })).status,
    ).toBe(200);
    const third = await nextTask(ctx, fixture.token);
    expect(third).not.toBeNull();
    expect(third!.nodeId).toBe("n3");
    expect((await uploadSessionLog(ctx, fixture.token, third!.taskId, third!.attempt)).status).toBe(200);
    expect(
      (await reportTask(ctx, fixture.token, third!, "succeeded", "结束", {
        sessionId: `session-${third!.taskId}`,
      })).status,
    ).toBe(200);
    const detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("done");
    expect(detail.body.outcome).toBe("succeeded");
  });

  test("TC-RUN-USAGE-002 失败/取消/超时带 usage 同样落库且结算结果不变", async () => {
    const cases = [
      { status: "failed" as const, workspacePath: "/work/run-usage-failed", outcome: "failed" },
      { status: "cancelled" as const, workspacePath: "/work/run-usage-cancelled", outcome: "cancelled" },
      { status: "timeout" as const, workspacePath: "/work/run-usage-timeout", outcome: null },
    ];
    for (const [index, item] of cases.entries()) {
      const { fixture, runId } = await fixtureAndRun(item.workspacePath);
      const task = await nextTask(ctx, fixture.token);
      expect(task).not.toBeNull();
      const uploaded = await uploadSessionLog(
        ctx,
        fixture.token,
        task!.taskId,
        task!.attempt,
      );
      expect(uploaded.status).toBe(200);
      const usage = {
        inputTokens: index + 1,
        outputTokens: index + 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 2 * index + 3,
      };
      const reported = await reportTask(ctx, fixture.token, task!, item.status, item.status, {
        sessionId: `session-${task!.taskId}`,
        usage,
      });
      expect(reported.status).toBe(200);
      expect(reported.body).toEqual({ taskId: task!.taskId, accepted: true });
      expect(await usageRows(task!.taskId)).toEqual([{ attempt: 1, ...usage }]);
      const detail = await getRun(ctx, runId);
      if (item.status === "timeout") {
        expect(detail.body.state).toBe("waiting_resume");
      } else {
        expect(detail.body.state).toBe("done");
        expect(detail.body.outcome).toBe(item.outcome);
      }
    }
  });

  test("TC-RUN-USAGE-003 缺失/部分/非法 usage 安全处理，结果仍被接受并推进", async () => {
    const { fixture, runId } = await fixtureAndRun("/work/run-usage-missing");
    const task = await nextTask(ctx, fixture.token);
    expect(task).not.toBeNull();
    expect((await uploadSessionLog(ctx, fixture.token, task!.taskId, task!.attempt)).status).toBe(200);
    const reported = await call(ctx.app, "POST", `/api/v1/executor/tasks/${task!.taskId}/result`, {
      headers: {
        ...EXECUTOR_PROTOCOL,
        authorization: `Bearer ${fixture.token}`,
      },
      body: {
        taskId: task!.taskId,
        attempt: task!.attempt,
        status: "succeeded",
        sessionId: `session-${task!.taskId}`,
        message: "缺少 usage",
        truncated: false,
        stopReason: "end_turn",
        error: null,
      },
    });
    expect(reported.status).toBe(200);
    expect(reported.body).toEqual({ taskId: task!.taskId, accepted: true });
    expect(await usageRows(task!.taskId)).toEqual([]);
    const detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("running");
    expect(detail.body.nodes.find((node: { nodeId: string }) => node.nodeId === "n2")?.state)
      .toBe("dispatched");

    const second = await nextTask(ctx, fixture.token);
    expect(second).not.toBeNull();
    expect(second!.nodeId).toBe("n2");
    expect((await uploadSessionLog(ctx, fixture.token, second!.taskId, second!.attempt)).status).toBe(200);
    const partial = await reportTask(ctx, fixture.token, second!, "succeeded", "部分合法", {
      sessionId: `session-${second!.taskId}`,
      usage: { inputTokens: -1, outputTokens: 6, cacheReadTokens: "bad", extra: 1 },
    });
    expect(partial.status).toBe(200);
    expect(partial.body).toEqual({ taskId: second!.taskId, accepted: true });
    expect(await usageRows(second!.taskId)).toEqual([{
      attempt: 1,
      inputTokens: 0,
      outputTokens: 6,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 6,
    }]);
  });

  test("TC-RUN-USAGE-005 同一 task 超时续跑多 attempt 各自记录，不互相覆盖", async () => {
    const { fixture, runId } = await fixtureAndRun("/work/run-usage-multi");
    const first = await nextTask(ctx, fixture.token);
    expect(first).not.toBeNull();
    expect((await uploadSessionLog(ctx, fixture.token, first!.taskId, first!.attempt)).status).toBe(200);
    const timedOut = await reportTask(ctx, fixture.token, first!, "timeout", "超时", {
      sessionId: `session-${first!.taskId}`,
      usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 },
    });
    expect(timedOut.status).toBe(200);
    expect(timedOut.body).toEqual({ taskId: first!.taskId, accepted: true });
    expect((await getRun(ctx, runId)).body.state).toBe("waiting_resume");
    expect(await usageRows(first!.taskId)).toEqual([{
      attempt: 1,
      inputTokens: 2,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 3,
    }]);

    await ctx.runService.resumeNode({ runId, nodeId: "n1", actor: null });
    const second = await nextTask(ctx, fixture.token);
    expect(second).not.toBeNull();
    expect(second!.taskId).toBe(first!.taskId);
    expect(second!.attempt).toBe(2);
    expect((await uploadSessionLog(ctx, fixture.token, second!.taskId, second!.attempt)).status).toBe(200);
    const succeeded = await reportTask(ctx, fixture.token, second!, "succeeded", "续跑完成", {
      sessionId: `session-${first!.taskId}`,
      usage: { inputTokens: 4, outputTokens: 2, cacheReadTokens: 1, totalTokens: 7 },
    });
    expect(succeeded.status).toBe(200);
    expect(succeeded.body).toEqual({ taskId: first!.taskId, accepted: true });
    expect(await usageRows(first!.taskId)).toEqual([
      {
        attempt: 1,
        inputTokens: 2,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 3,
      },
      {
        attempt: 2,
        inputTokens: 4,
        outputTokens: 2,
        cacheReadTokens: 1,
        cacheWriteTokens: 0,
        totalTokens: 7,
      },
    ]);
    expect((await getRun(ctx, runId)).body.state).toBe("running");
  });

  test("TC-RUN-USAGE-004 用量写入失败不影响 handleTaskResult 接受、节点结算与运行推进", async () => {
    await ctx.db.query(`
      create or replace function fail_task_usage_write_run() returns trigger as $$
      begin
        raise exception 'task_usage write failed';
      end;
      $$ language plpgsql
    `);
    await ctx.db.query(
      `create trigger task_usage_fail_write_run before insert or update on task_usage
         for each row execute function fail_task_usage_write_run()`,
    );
    try {
      const { fixture, runId } = await fixtureAndRun("/work/run-usage-write-fail");
      const task = await nextTask(ctx, fixture.token);
      expect(task).not.toBeNull();
      expect((await uploadSessionLog(ctx, fixture.token, task!.taskId, task!.attempt)).status).toBe(200);
      const reported = await reportTask(ctx, fixture.token, task!, "succeeded", "完成", {
        sessionId: `session-${task!.taskId}`,
        usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 },
      });
      expect(reported.status).toBe(200);
      expect(reported.body).toEqual({ taskId: task!.taskId, accepted: true });
      expect(await ctx.scheduler.inspect(task!.taskId)).toMatchObject({
        state: "done",
        outcome: "succeeded",
      });
      expect(await usageRows(task!.taskId)).toEqual([]);
      const detail = await getRun(ctx, runId);
      expect(detail.body.state).toBe("running");
      expect(detail.body.nodes.find((node: { nodeId: string }) => node.nodeId === "n1")?.state)
        .toBe("succeeded");
      expect(detail.body.nodes.find((node: { nodeId: string }) => node.nodeId === "n2")?.state)
        .toBe("dispatched");
    } finally {
      await ctx.db.query("drop trigger if exists task_usage_fail_write_run on task_usage");
      await ctx.db.query("drop function if exists fail_task_usage_write_run()");
    }
  });
});
