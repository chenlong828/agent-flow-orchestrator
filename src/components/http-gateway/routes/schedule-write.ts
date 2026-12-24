import { ensureBoolean } from "../../../core/kernel/index.ts";
import { json } from "../respond.ts";
import { parseIfMatch, readJsonObject } from "../validation.ts";

type MutationResult = { id: string; revision: number };

/** 创建资源并返回 201 与 Location；触发器与计划任务共用。 */
export async function createWithLocation(
  request: Request,
  fields: readonly string[],
  locationPrefix: string,
  actor: string,
  write: (body: Record<string, unknown>, actor: string) => Promise<MutationResult>,
): Promise<Response> {
  const body = await readJsonObject(request, fields);
  const created = await write(body, actor);
  return json(created, 201, { Location: `${locationPrefix}/${created.id}` });
}

/** 计划任务相关资源共用的 If-Match 更新入口。 */
export async function updateWithRevision(
  request: Request,
  fields: readonly string[],
  write: (revision: number, body: Record<string, unknown>) => Promise<MutationResult>,
): Promise<Response> {
  const revision = parseIfMatch(request);
  const body = await readJsonObject(request, fields);
  return json(await write(revision, body));
}

/** 计划任务相关资源共用的启停入口。 */
export async function setEnabledWithRevision(
  request: Request,
  write: (revision: number, enabled: boolean) => Promise<MutationResult>,
): Promise<Response> {
  const revision = parseIfMatch(request);
  const body = await readJsonObject(request, ["enabled"]);
  return json(await write(revision, ensureBoolean(body.enabled, "enabled")));
}
