#!/usr/bin/env bash
# dev 环境统一入口：共享 PG → orchaster(3101) → UI(3001) → client(17891)。
#
# 用法（在系统 Terminal 执行）：
#   ./dev-env.sh start
#   ./dev-env.sh stop
#   ./dev-env.sh restart
#   ./dev-env.sh status
#   ./dev-env.sh health
#   ./dev-env.sh watch|unwatch
#   ./dev-env.sh logs [orchaster|client|ui|watch] [--follow] [--lines n]
#
# PG 是 dev 与 local 共用的实例（127.0.0.1:54330），stop 默认不停 PG。
# UI 由本脚本内的小型 supervisor 托管，异常退出会自动拉起。
# start/restart 默认拉起三仓源码/契约监听器；DEV_WATCH=0 可关闭。
set -euo pipefail

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
ORCH_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HARNESS_ROOT="$(cd "${ORCH_ROOT}/.." && pwd)"
CLIENT_ROOT="${HARNESS_ROOT}/agent-flow-client"
UI_ROOT="${HARNESS_ROOT}/agent-flow-ui"
LOCAL_ROOT="${AGENT_FLOW_LOCAL_ROOT:-${HOME}/productive/agent-flow}"
AF_BIN="${LOCAL_ROOT}/bin/af"
PG_CTL="${LOCAL_ROOT}/runtime/pg/bin/pg_ctl"
PG_DATA="${LOCAL_ROOT}/data/pgdata"
STATE_DIR="${ORCH_ROOT}/.local/dev-env"
UI_PID="${STATE_DIR}/ui.pid"
UI_CHILD="${STATE_DIR}/ui-child.pid"
UI_STOP="${STATE_DIR}/ui.stop"
UI_LOG="${STATE_DIR}/ui.log"
UI_SUPERVISE_LOG="${STATE_DIR}/ui-supervise.log"
WATCH_PID="${STATE_DIR}/watch.pid"
WATCH_LOG="${STATE_DIR}/watch.log"

ORCH_PORT="${DEV_ORCH_PORT:-3101}"
UI_PORT="${DEV_UI_PORT:-3001}"
CLIENT_OBS_PORT="${DEV_CLIENT_OBS_PORT:-17891}"
UI_START_TIMEOUT="${DEV_UI_START_TIMEOUT:-30}"
NODE_BIN="${NODE_BIN:-/opt/homebrew/bin/node}"
if [ ! -x "${NODE_BIN}" ]; then
  NODE_BIN="$(command -v node || true)"
fi

case "${UI_START_TIMEOUT}" in
  '' | *[!0-9]*) UI_START_TIMEOUT=30 ;;
esac

log() { printf '%s\n' "$*"; }
fail() { echo "dev-env: $*" >&2; exit 1; }

find_bun() {
  if [ -n "${BUN_BIN:-}" ] && [ -x "${BUN_BIN}" ]; then
    printf '%s' "${BUN_BIN}"
    return 0
  fi
  if [ -x "${ORCH_ROOT}/.local/bun/bun" ]; then
    printf '%s' "${ORCH_ROOT}/.local/bun/bun"
    return 0
  fi
  if command -v bun >/dev/null 2>&1; then
    command -v bun
    return 0
  fi
  for candidate in "${BUN_INSTALL:+${BUN_INSTALL}/bin/bun}" "$HOME/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}
BUN_BIN_PATH="$(find_bun || true)"

# 本机可能有按需设置的 ALL_PROXY / http_proxy；本机服务健康检查必须直连。
# curl 显式 --noproxy，子进程（Bun/Node fetch）靠 NO_PROXY 绕过 127.0.0.1。
add_no_proxy() {
  local current="${NO_PROXY:-${no_proxy:-}}" item
  for item in 127.0.0.1 localhost ::1; do
    case ",$current," in
      *",$item,"*) ;;
      *) current="${current:+$current,}$item" ;;
    esac
  done
  export NO_PROXY="$current"
  export no_proxy="$current"
}
add_no_proxy

# DSH 会话的 DSH_* 会被 client 拉起的 DSH 子进程继承（client 以 {...process.env} 起 DSH），
# 起停前统一清掉；守卫仍按进入时的 DSH_SESSION_ID 判断。
clear_dsh_env() {
  for name in DSH_SESSION_ID DSH_HOME DSH_PROFILE DSH_PROFILE_DIR DSH_WEB_URL DSH_INSTALL_DIR DSH_NODE_EXECUTABLE DSH_SHELL; do
    unset "${name}" 2>/dev/null || true
  done
}

assert_terminal() {
  local dsh_session="${DSH_SESSION_ID:-}"
  clear_dsh_env
  if [ -n "${dsh_session}" ]; then
    fail "请在系统 Terminal 执行 start/stop/restart/watch/unwatch；DSH 会话会继承文件沙箱与 DSH_* 变量。status/health/logs 不受限。"
  fi
}

[ -x "${AF_BIN}" ] || fail "找不到 local 的 af：${AF_BIN}"
[ -x "${PG_CTL}" ] || fail "找不到 pg_ctl：${PG_CTL}"
[ -d "${CLIENT_ROOT}" ] || fail "找不到 client 仓库：${CLIENT_ROOT}"
[ -d "${UI_ROOT}" ] || fail "找不到 UI 仓库：${UI_ROOT}"
[ -n "${NODE_BIN}" ] && [ -x "${NODE_BIN}" ] || fail "找不到 node（设置 NODE_BIN）"

pg_running() { "${PG_CTL}" -D "${PG_DATA}" status >/dev/null 2>&1; }

ensure_pg() {
  if pg_running; then
    log "PG 已在运行（:54330）"
  else
    log "启动共享 PG（:54330）..."
    "${AF_BIN}" start pg
  fi
}

orch_running() {
  "${ORCH_ROOT}/scripts/start-dev.sh" status 2>&1 | grep -q 'supervisor pid=.*alive'
}

start_orch() {
  if orch_running; then
    log "dev orchaster 已在运行（:${ORCH_PORT}）"
    return 0
  fi
  log "启动 dev orchaster（:${ORCH_PORT}）..."
  if ! "${ORCH_ROOT}/scripts/start-dev.sh" start; then
    log "dev orchaster 启动失败，见 ${ORCH_ROOT}/.local/logs/orchestrator.out"
    return 1
  fi
  return 0
}

stop_orch() {
  "${ORCH_ROOT}/scripts/start-dev.sh" stop >/dev/null 2>&1 || true
}

client_status() {
  ( cd "${CLIENT_ROOT}" && env -u DSH_HOME ./scripts/serve-dev.sh status 2>&1 )
}

client_running() {
  client_status | grep -q 'serve 运行中'
}

start_client() {
  if client_running; then
    log "dev client 已在运行（观测面 :${CLIENT_OBS_PORT}）"
    return 0
  fi
  log "启动 dev client（观测面 :${CLIENT_OBS_PORT}）..."
  if ! ( cd "${CLIENT_ROOT}" && env -u DSH_HOME ./scripts/serve-dev.sh start ); then
    log "dev client 启动失败，见 ${CLIENT_ROOT}/.agent-flow-client/orchaster-stub/state/logs/serve.out"
    return 1
  fi
  return 0
}

stop_client() {
  ( cd "${CLIENT_ROOT}" && env -u DSH_HOME ./scripts/serve-dev.sh stop ) >/dev/null 2>&1 || true
}

ui_healthy() {
  local code
  code="$(curl --noproxy '*' -s -o /dev/null -w '%{http_code}' -m 1 "http://127.0.0.1:${UI_PORT}/pages/workflow-list.html" 2>/dev/null || true)"
  [ "$code" = "200" ]
}

ui_supervisor_alive() {
  [ -f "${UI_PID}" ] || return 1
  local pid
  pid="$(cat "${UI_PID}" 2>/dev/null || true)"
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null
}

ui_child_pid() {
  [ -f "${UI_CHILD}" ] && cat "${UI_CHILD}" 2>/dev/null || true
}

ui_supervise() {
  # 在自己的会话里运行，避免随调用方进程组一起被回收；exec 保留 pid，pid 文件继续有效。
  if [ "${AF_UI_SUPERVISE_DETACHED:-}" != "1" ] && command -v perl >/dev/null 2>&1; then
    export AF_UI_SUPERVISE_DETACHED=1
    exec perl -e 'use POSIX (); eval { POSIX::setsid(); }; exec @ARGV or exit 127;' "$0" "__ui-supervise"
  fi
  mkdir -p "${STATE_DIR}"
  rm -f "${UI_STOP}"
  local child=""
  trap 'touch "${UI_STOP}" 2>/dev/null || true; if [ -n "${child:-}" ]; then kill "$child" 2>/dev/null || true; fi; exit 0' TERM INT
  while :; do
    [ -f "${UI_STOP}" ] && break
    ( cd "${UI_ROOT}" && PORT="${UI_PORT}" API_BASE="http://127.0.0.1:${ORCH_PORT}" exec "${NODE_BIN}" server.js ) >> "${UI_LOG}" 2>&1 &
    child=$!
    echo "$child" > "${UI_CHILD}"
    wait "$child" || true
    [ -f "${UI_STOP}" ] && break
    echo "[$(date '+%F %T')] ui exited; restart in 1s" >> "${UI_SUPERVISE_LOG}"
    sleep 1
  done
  rm -f "${UI_CHILD}" "${UI_STOP}"
}

start_ui() {
  if ui_healthy; then
    log "dev UI 已健康（:${UI_PORT}）"
    return 0
  fi
  if ui_supervisor_alive; then
    log "dev UI supervisor 已在运行（pid=$(cat "${UI_PID}")），等待健康..."
  else
    # 上一轮 stop 可能还没释放端口；先等它退出，不要把别人的监听进程当成自己的。
    local i=0
    while lsof -nP -iTCP:"${UI_PORT}" -sTCP:LISTEN >/dev/null 2>&1 && [ "$i" -lt 25 ]; do
      sleep 0.2
      i=$((i + 1))
    done
    if lsof -nP -iTCP:"${UI_PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
      log "端口 ${UI_PORT} 已被其他进程占用"
      return 1
    fi
    mkdir -p "${STATE_DIR}"
    rm -f "${UI_STOP}"
    nohup "${SCRIPT_PATH}" __ui-supervise >> "${UI_SUPERVISE_LOG}" 2>&1 &
    echo $! > "${UI_PID}"
  fi
  local deadline=$(( $(date +%s) + UI_START_TIMEOUT ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if ui_healthy; then
      log "dev UI 已启动（:${UI_PORT}）"
      return 0
    fi
    if ! ui_supervisor_alive; then
      if ui_healthy; then
        log "dev UI 已启动（:${UI_PORT}）"
        return 0
      fi
      log "dev UI supervisor 已退出，见 ${UI_SUPERVISE_LOG}"
      tail -n 20 "${UI_SUPERVISE_LOG}" 2>/dev/null || true
      return 1
    fi
    sleep 0.5
  done
  log "dev UI 未在 ${UI_START_TIMEOUT}s 内就绪，见 ${UI_LOG}"
  tail -n 20 "${UI_LOG}" 2>/dev/null || true
  return 1
}

stop_ui() {
  touch "${UI_STOP}" 2>/dev/null || true
  if [ -f "${UI_PID}" ]; then
    kill "$(cat "${UI_PID}")" 2>/dev/null || true
  fi
  local child
  child="$(ui_child_pid)"
  [ -n "$child" ] && kill "$child" 2>/dev/null || true
  local i=0
  while [ "$i" -lt 20 ]; do
    ui_supervisor_alive || break
    sleep 0.5
    i=$((i + 1))
  done
  if ui_supervisor_alive; then
    kill -9 "$(cat "${UI_PID}")" 2>/dev/null || true
  fi
  child="$(ui_child_pid)"
  if [ -n "$child" ]; then
    i=0
    while kill -0 "$child" 2>/dev/null && [ "$i" -lt 25 ]; do
      sleep 0.2
      i=$((i + 1))
    done
    kill -9 "$child" 2>/dev/null || true
  fi
  i=0
  while lsof -nP -iTCP:"${UI_PORT}" -sTCP:LISTEN >/dev/null 2>&1 && [ "$i" -lt 25 ]; do
    sleep 0.2
    i=$((i + 1))
  done
  rm -f "${UI_PID}" "${UI_CHILD}" "${UI_STOP}"
}

watch_running() {
  [ -f "${WATCH_PID}" ] || return 1
  local pid
  pid="$(cat "${WATCH_PID}" 2>/dev/null || true)"
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null
}

start_watch() {
  if watch_running; then
    log "dev 监听器已在运行（pid=$(cat "${WATCH_PID}")）"
    return 0
  fi
  if [ -z "${BUN_BIN_PATH}" ]; then
    log "找不到 bun，无法启动 dev 监听器"
    return 1
  fi
  mkdir -p "${STATE_DIR}"
  # 和 UI supervisor 一样自建会话，避免随调用方终端一起退出；exec 保留 pid。
  if command -v perl >/dev/null 2>&1; then
    nohup perl -e 'use POSIX (); eval { POSIX::setsid(); }; exec @ARGV or exit 127;' \
      "${BUN_BIN_PATH}" run "${ORCH_ROOT}/scripts/dev-watch.ts" >> "${WATCH_LOG}" 2>&1 &
  else
    nohup "${BUN_BIN_PATH}" run "${ORCH_ROOT}/scripts/dev-watch.ts" >> "${WATCH_LOG}" 2>&1 &
  fi
  echo $! > "${WATCH_PID}"
  sleep 0.3
  if ! watch_running; then
    log "dev 监听器启动失败，见 ${WATCH_LOG}"
    tail -n 20 "${WATCH_LOG}" 2>/dev/null || true
    rm -f "${WATCH_PID}"
    return 1
  fi
  log "dev 监听器已启动（pid=$(cat "${WATCH_PID}")，三仓源码/契约变化自动重启）"
  return 0
}

stop_watch() {
  if ! watch_running; then
    rm -f "${WATCH_PID}"
    return 0
  fi
  local pid
  pid="$(cat "${WATCH_PID}" 2>/dev/null || true)"
  [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  local i=0
  while watch_running && [ "$i" -lt 25 ]; do
    sleep 0.2
    i=$((i + 1))
  done
  if watch_running; then
    kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "${WATCH_PID}"
}

start_services() {
  local failed=0
  # 单个服务失败不阻断后面的启动；最后统一用 health 汇总，避免 client 永远没机会起来。
  if ! start_orch; then failed=1; fi
  if ! start_ui; then failed=1; fi
  if ! start_client; then failed=1; fi
  if [ "${DEV_WATCH:-1}" != "0" ]; then
    if ! start_watch; then failed=1; fi
  fi
  log "dev UI: http://127.0.0.1:${UI_PORT}"
  log "dev orchaster: http://127.0.0.1:${ORCH_PORT}"
  if ! health; then failed=1; fi
  return "$failed"
}

status() {
  log "== dev 环境 =="
  if pg_running; then log "PG        running  :54330"; else log "PG        stopped  :54330"; fi
  log "-- orchaster --"
  "${ORCH_ROOT}/scripts/start-dev.sh" status 2>&1 | head -5 || true
  log "-- client --"
  client_status 2>/dev/null | grep -E 'serve 运行中|serve pid|scheduler|重启次数' | head -5 || true
  log "-- UI --"
  if ui_supervisor_alive; then
    log "supervisor pid=$(cat "${UI_PID}") child=$(ui_child_pid)"
  else
    log "supervisor not running"
  fi
  if ui_healthy; then log "UI        healthy  :${UI_PORT}"; else log "UI        down     :${UI_PORT}"; fi
  log "-- watcher --"
  if watch_running; then
    log "watch pid=$(cat "${WATCH_PID}")"
  else
    log "watch not running"
  fi
}

health() {
  local failed=0
  check() {
    local name="$1" url="$2" code
    code="$(curl --noproxy '*' -s -o /dev/null -w '%{http_code}' -m 3 "$url" 2>/dev/null || true)"
    if [ "$code" = "200" ]; then
      log "OK   $name"
    else
      log "FAIL $name (http=$code)"
      failed=1
    fi
  }
  if pg_running; then log "OK   PG :54330"; else log "FAIL PG :54330"; failed=1; fi
  check "orchaster healthz" "http://127.0.0.1:${ORCH_PORT}/healthz"
  check "UI 工作流列表" "http://127.0.0.1:${UI_PORT}/pages/workflow-list.html"
  check "UI BFF healthz" "http://127.0.0.1:${UI_PORT}/healthz"
  check "client 观测面" "http://127.0.0.1:${CLIENT_OBS_PORT}/api/v1/observability/health"
  return "$failed"
}

logs() {
  local service="${1:-orchaster}"
  shift || true
  local lines=50 follow=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --follow) follow=1 ;;
      --lines) shift; lines="${1:-50}" ;;
      *) fail "未知参数：$1" ;;
    esac
    shift || true
  done
  local path
  case "$service" in
    orchaster) path="${ORCH_ROOT}/.local/logs/orchestrator.out" ;;
    client) path="${CLIENT_ROOT}/.agent-flow-client/orchaster-stub/state/logs/serve.out" ;;
    ui) path="${UI_LOG}" ;;
    watch) path="${WATCH_LOG}" ;;
    *) fail "未知服务：$service（可选 orchaster/client/ui/watch）" ;;
  esac
  [ -f "$path" ] || fail "日志不存在：$path"
  if [ "$follow" = "1" ]; then
    tail -n "$lines" -f "$path"
  else
    tail -n "$lines" "$path"
  fi
}

help() {
  cat <<'EOF'
dev 环境统一入口

用法：
  ./dev-env.sh start       # PG → orchaster(3101) → UI(3001) → client(17891)
  ./dev-env.sh stop        # 停监听器、UI、orchaster、client，默认不停共享 PG
  ./dev-env.sh restart
  ./dev-env.sh status
  ./dev-env.sh health
  ./dev-env.sh watch       # 只启动三仓源码/契约监听器
  ./dev-env.sh unwatch     # 只停监听器
  ./dev-env.sh logs [orchaster|client|ui|watch] [--follow] [--lines n]

start/stop/restart/watch/unwatch 必须在系统 Terminal 执行；status/health/logs 只读。
共享 PG 由 local 的 af 管理；dev 单独运行时本脚本会调用 `af start pg`。
start/restart 默认拉起监听器；DEV_WATCH=0 可关闭，DEV_UI_START_TIMEOUT 可调 UI 等待秒数。
EOF
}

if [ "${1:-}" = "__ui-supervise" ]; then
  ui_supervise
  exit 0
fi

command="${1:-help}"
shift || true

case "$command" in
  start)
    assert_terminal
    ensure_pg
    start_services
    ;;
  stop)
    assert_terminal
    stop_watch
    stop_ui
    stop_client
    stop_orch
    log "dev 服务已停止；共享 PG 保持运行（:54330）"
    ;;
  restart)
    assert_terminal
    stop_watch
    stop_ui
    stop_client
    stop_orch
    ensure_pg
    start_services
    ;;
  watch)
    assert_terminal
    start_watch
    ;;
  unwatch)
    assert_terminal
    stop_watch
    log "dev 监听器已停止"
    ;;
  status)
    status
    ;;
  health)
    health
    ;;
  logs)
    logs "$@"
    ;;
  help | --help | -h)
    help
    ;;
  *)
    fail "未知命令：$command"
    ;;
esac
