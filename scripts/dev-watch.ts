#!/usr/bin/env bun
/**
 * dev 环境文件监听：三仓源码、契约与配置变化后自动重启对应服务。
 *
 * 由 dev-env.sh 的 start/restart 拉起，日志写到 .local/dev-env/watch.log。
 * 单独运行：bun run scripts/dev-watch.ts
 *
 * 监听范围（不监听 node_modules、.git、.local、client 状态目录等）：
 *   orchaster  src/、config/、db/migrations/、package.json
 *   client     src/、.config、package.json
 *   ui         server.js、bff/、pages/、assets/
 *
 * 动作：orchaster/client 调各自的 reload（只重启子进程）；ui 杀掉当前子进程，
 * 由 dev-env.sh 的 UI supervisor 自动拉起。服务未运行时不主动启动。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

const ORCH_ROOT = resolve(import.meta.dir, "..");
const HARNESS_ROOT = resolve(ORCH_ROOT, "..");
const CLIENT_ROOT = join(HARNESS_ROOT, "agent-flow-client");
const UI_ROOT = join(HARNESS_ROOT, "agent-flow-ui");
const UI_CHILD = join(ORCH_ROOT, ".local", "dev-env", "ui-child.pid");

const POLL_MS = readPositiveInt(process.env.DEV_WATCH_POLL_MS, 1000);
const DEBOUNCE_MS = readPositiveInt(process.env.DEV_WATCH_DEBOUNCE_MS, 800);
const RELOAD_TIMEOUT_MS = 30_000;
const UI_RESTART_TIMEOUT_MS = 10_000;

/** 目录名与文件后缀的忽略规则；路径统一用 / 分隔。 */
const IGNORED = /(^|\/)(node_modules|\.git|\.local|\.local-only|\.agent-flow-client|dist|coverage|archives|runs|logs)(\/|$)|\.(log|tmp|swp|pid)$/;

type Service = "orchaster" | "client" | "ui";
type Target = { service: Service; root: string; paths: string[] };
type Snapshot = Map<string, string>;

const TARGETS: Target[] = [
  { service: "orchaster", root: ORCH_ROOT, paths: ["src", "config", "db/migrations", "package.json"] },
  { service: "client", root: CLIENT_ROOT, paths: ["src", ".config", "package.json"] },
  { service: "ui", root: UI_ROOT, paths: ["server.js", "bff", "pages", "assets"] },
];

const snapshots = new Map<Service, Snapshot>();
const dirtyAt = new Map<Service, number>();
let reloading = false;

function readPositiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function log(message: string): void {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function snapshotTarget(target: Target): Snapshot {
  const out: Snapshot = new Map();
  for (const path of target.paths) snapshotPath(target.root, path, out);
  return out;
}

/** 递归采集文件的 mtime 与大小；符号链接跳过，避免跨出仓库或循环。 */
function snapshotPath(root: string, relative: string, out: Snapshot): void {
  if (relative === "" || IGNORED.test(relative)) return;
  const absolute = join(root, relative);
  let info;
  try {
    info = statSync(absolute);
  } catch {
    return;
  }
  if (info.isFile()) {
    out.set(relative, `${info.mtimeMs}:${info.size}`);
    return;
  }
  if (!info.isDirectory()) return;
  let entries;
  try {
    entries = readdirSync(absolute, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === ".DS_Store" || entry.isSymbolicLink()) continue;
    const child = `${relative}/${entry.name}`;
    if (IGNORED.test(child)) continue;
    if (entry.isDirectory()) snapshotPath(root, child, out);
    else if (entry.isFile()) {
      try {
        const fileInfo = statSync(join(root, child));
        out.set(child, `${fileInfo.mtimeMs}:${fileInfo.size}`);
      } catch {
        // 扫描期间被删除的文件忽略。
      }
    }
  }
}

function changedFiles(before: Snapshot, after: Snapshot): string[] {
  const changed: string[] = [];
  for (const [path, signature] of after) {
    if (before.get(path) !== signature) changed.push(path);
  }
  for (const path of before.keys()) {
    if (!after.has(path)) changed.push(path);
  }
  return changed;
}

function poll(): void {
  for (const target of TARGETS) {
    let next: Snapshot;
    try {
      next = snapshotTarget(target);
    } catch (error) {
      log(`扫描 ${target.service} 失败：${(error as Error).message}`);
      continue;
    }
    const previous = snapshots.get(target.service);
    snapshots.set(target.service, next);
    if (previous === undefined) continue;
    const changed = changedFiles(previous, next);
    if (changed.length === 0) continue;
    dirtyAt.set(target.service, Date.now());
    const sample = changed.slice(0, 5).join(", ");
    const more = changed.length > 5 ? ` 等 ${changed.length} 个文件` : "";
    log(`${target.service} 变更：${sample}${more}`);
  }
  void flush();
}

/** 去抖后串行执行；reload 期间的新变更留到下一轮，不并发重启同一服务。 */
async function flush(): Promise<void> {
  if (reloading) return;
  reloading = true;
  try {
    let worked = true;
    while (worked) {
      worked = false;
      for (const target of TARGETS) {
        const at = dirtyAt.get(target.service);
        if (at === undefined || Date.now() - at < DEBOUNCE_MS) continue;
        dirtyAt.delete(target.service);
        worked = true;
        await reload(target.service);
      }
    }
  } finally {
    reloading = false;
  }
}

async function reload(service: Service): Promise<void> {
  const startedAt = Date.now();
  log(`reload ${service} ...`);
  try {
    if (service === "ui") await reloadUi();
    else await reloadProcess(service);
    log(`reload ${service} 完成（${Date.now() - startedAt}ms）`);
  } catch (error) {
    log(`reload ${service} 失败：${(error as Error).message}`);
  }
}

async function reloadProcess(service: "orchaster" | "client"): Promise<void> {
  const cwd = service === "orchaster" ? ORCH_ROOT : CLIENT_ROOT;
  const script = service === "orchaster" ? "scripts/start-dev.sh" : "scripts/serve-dev.sh";
  const result = await runCommand("bash", [script, "reload"], cwd);
  if (result.code !== 0) {
    throw new Error(result.output.trim() || `退出码 ${result.code}`);
  }
}

/** 杀掉 UI 子进程后等待 supervisor 写回新的 pid；supervisor 不在时停止等待并报错。 */
async function reloadUi(): Promise<void> {
  const previous = readUiChild();
  if (previous === null) {
    log("ui 未运行，跳过");
    return;
  }
  try {
    process.kill(previous, "SIGTERM");
  } catch {
    // 进程已经退出，继续等 supervisor 拉起新进程。
  }
  const deadline = Date.now() + UI_RESTART_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await Bun.sleep(200);
    const next = readUiChild();
    if (next !== null && next !== previous) return;
  }
  throw new Error(`UI 子进程未在 ${UI_RESTART_TIMEOUT_MS / 1000}s 内重启（旧 pid=${previous}）`);
}

function readUiChild(): number | null {
  try {
    const pid = Number(readFileSync(UI_CHILD, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function runCommand(command: string, args: string[], cwd: string): Promise<{ code: number; output: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { cwd, env: process.env });
    let output = "";
    let settled = false;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ code, output });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(1);
    }, RELOAD_TIMEOUT_MS);
    child.stdout?.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      output += String(chunk);
    });
    child.once("error", (error) => {
      output += error.message;
      finish(1);
    });
    child.once("exit", (code, signal) => {
      finish(code ?? (signal === null ? 0 : 1));
    });
  });
}

function main(): void {
  log(`dev 监听器启动：poll=${POLL_MS}ms debounce=${DEBOUNCE_MS}ms`);
  for (const target of TARGETS) snapshots.set(target.service, snapshotTarget(target));
  const timer = setInterval(poll, POLL_MS);
  const stop = (): void => {
    clearInterval(timer);
    log("dev 监听器退出");
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main();
