#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

usage() {
  cat <<'EOF'
Usage: bash loura.sh COMMAND [OPTIONS]

  up                 Build and start the API, worker, and database
  stop               Gracefully stop the stack
  status             Show container status
  logs [SERVICE...]  Follow service logs
  samples [--count N]  Submit up to 300 randomized tickets (default: 10)
  eval [OPTIONS]     Run the evaluation suite

Examples:
  bash loura.sh up
  bash loura.sh eval --mode live --concurrency 32
  bash loura.sh eval --help
EOF
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf 'Install %s and make it available on PATH.\n' "$1" >&2
    exit 1
  fi
}

run_eval() {
  require_command bun
  require_command uv

  local mode=local
  local expects_mode=false
  local arg
  for arg in "$@"; do
    if [[ $expects_mode == true ]]; then
      mode=$arg
      expects_mode=false
      continue
    fi
    case "$arg" in
      --mode) expects_mode=true ;;
      --mode=*) mode=${arg#*=} ;;
      -h|--help) exec bun run eval "$@" ;;
    esac
  done

  bun install --frozen-lockfile
  if [[ $mode == local ]]; then
    bun run model:prepare
  fi
  exec bun run eval "$@"
}

action=${1:-help}
if (($#)); then
  shift
fi

case "$action" in
  up|stop|status)
    if (($#)); then
      printf 'The %s command takes no arguments.\n' "$action" >&2
      exit 2
    fi
    ;;
esac

case "$action" in
  up|stop|status|logs|samples) require_command docker ;;
esac

case "$action" in
  up)
    docker compose up -d --build --wait
    printf '\nSwagger UI http://%s/docs\n' "$(docker compose port api 3000)"
    ;;
  stop)
    exec docker compose stop
    ;;
  status)
    exec docker compose ps -a
    ;;
  logs)
    exec docker compose logs --follow "$@"
    ;;
  samples)
    exec docker compose exec -T api bun run load:samples "$@"
    ;;
  eval)
    run_eval "$@"
    ;;
  help|-h|--help)
    usage
    ;;
  *)
    printf 'Unknown command %s\n\n' "$action" >&2
    usage >&2
    exit 2
    ;;
esac
