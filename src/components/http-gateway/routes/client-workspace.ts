import { NotFoundError, ValidationError } from "../../../core/kernel/index.ts";
import type { ClientWorkspaceService } from "../../client-workspace/index.ts";
import { WORKSPACE_DIRECTORY_FIELDS, WORKSPACE_REGISTER_FIELDS } from "../fields.ts";
import { json, noContent, previewImage } from "../respond.ts";
import { actorFrom, assertUuid, queryValue, readJsonObject } from "../validation.ts";
import type { RouteContext } from "./types.ts";

function requireClientWorkspace(ctx: RouteContext): ClientWorkspaceService {
  if (ctx.deps.clientWorkspaceService === undefined) {
    throw new ValidationError("path", "工作区管理未装配");
  }
  return ctx.deps.clientWorkspaceService;
}

/** 客户端工作区：/clients/{clientId}/workspaces、/files、/directories（API-63–API-68）。 */
export async function handleClientWorkspace(ctx: RouteContext): Promise<Response> {
  const service = requireClientWorkspace(ctx);
  const { path, segments } = ctx;
  const clientId = segments[1];
  if (clientId === undefined) throw new NotFoundError("路径", path);
  if (segments[2] === "workspaces") return routeWorkspaces(ctx, service, clientId);
  if (segments[2] === "files") return routeFiles(ctx, service, clientId);
  if (segments[2] === "directories") return routeDirectories(ctx, service, clientId);
  throw new NotFoundError("路径", path);
}

async function routeWorkspaces(
  ctx: RouteContext,
  service: ClientWorkspaceService,
  clientId: string,
): Promise<Response> {
  const { request, path, segments, deps } = ctx;
  if (segments.length === 3) {
    if (request.method === "GET") return json({ items: await service.list(clientId) });
    if (request.method === "POST") {
      const body = await readJsonObject(request, WORKSPACE_REGISTER_FIELDS);
      const workspace = await service.register({
        clientId,
        name: body.name as string,
        path: body.path as string,
        actor: actorFrom(request, deps.actor),
      });
      return json(workspace, 201);
    }
    throw new NotFoundError("路径", path);
  }
  if (segments.length === 4 && request.method === "DELETE") {
    const workspaceId = assertUuid(segments[3], "workspaceId");
    await service.unregister({ clientId, workspaceId });
    return noContent();
  }
  throw new NotFoundError("路径", path);
}

async function routeFiles(
  ctx: RouteContext,
  service: ClientWorkspaceService,
  clientId: string,
): Promise<Response> {
  const { request, url, path, segments } = ctx;
  if (segments.length === 3 && request.method === "GET") {
    const pathValue = queryValue(url, "path");
    const listing = await service.listDirectory(
      pathValue === undefined || pathValue === "" ? { clientId } : { clientId, path: pathValue },
    );
    return json(listing);
  }
  if (
    segments.length === 4
    && segments[3] === "content"
    && request.method === "GET"
  ) {
    const pathValue = queryValue(url, "path");
    if (pathValue === undefined) throw new ValidationError("path", "不能为空");
    return json(await service.readFile({ clientId, path: pathValue }));
  }
  if (
    segments.length === 4
    && segments[3] === "raw"
    && request.method === "GET"
  ) {
    const pathValue = queryValue(url, "path");
    if (pathValue === undefined || pathValue === "") throw new ValidationError("path", "不能为空");
    return await previewImage(await service.readFileRaw({ clientId, path: pathValue }));
  }
  throw new NotFoundError("路径", path);
}

async function routeDirectories(
  ctx: RouteContext,
  service: ClientWorkspaceService,
  clientId: string,
): Promise<Response> {
  const { request, path, segments } = ctx;
  if (segments.length === 3 && request.method === "POST") {
    const body = await readJsonObject(request, WORKSPACE_DIRECTORY_FIELDS);
    const created = await service.createDirectory({ clientId, path: body.path as string });
    return json(created, 201);
  }
  throw new NotFoundError("路径", path);
}
