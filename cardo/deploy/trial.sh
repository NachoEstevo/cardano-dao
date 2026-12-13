#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

origin=${1:-}
action=${2:-up}
project=${CARDO_PROJECT:-cardo-trial}
port=${CARDO_PORT:-4192}
if [[ $# -gt 2 || ! $origin =~ ^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(:[1-9][0-9]{0,4})?$ ]]; then
  echo "Usage: bash cardo/deploy/trial.sh https://cards.example.org [up|ps|stop]" >&2
  exit 2
fi
if [[ $origin =~ :([0-9]+)$ ]] && (( BASH_REMATCH[1] == 443 || BASH_REMATCH[1] > 65535 )); then
  echo "Use a valid port and omit the default HTTPS port." >&2
  exit 2
fi
[[ $project =~ ^cardo-[a-z0-9-]+$ ]] || { echo "Invalid trial project." >&2; exit 2; }
[[ $port =~ ^[1-9][0-9]{3,4}$ ]] && (( port >= 1024 && port <= 65535 )) || { echo "Invalid loopback port." >&2; exit 2; }
export CARDO_ORIGIN="$origin" CARDO_PORT="$port"
export CARDO_SECRET_FILE="${CARDO_SECRET_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/$project/db.secret}"
compose=(docker compose --project-name "$project" --env-file .env.example -f compose.yaml)
"${compose[@]}" config --quiet
case $action in
  up)
    if [[ ! -e $CARDO_SECRET_FILE ]]; then
      existing=$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project")
      if [[ -n $existing ]]; then
        echo "This trial already has storage. Restore its owner credential before starting." >&2
        exit 1
      fi
      mkdir -p -- "$(dirname -- "$CARDO_SECRET_FILE")"
      (set -C; openssl rand -hex 32 > "$CARDO_SECRET_FILE")
    fi
    if [[ -L $CARDO_SECRET_FILE || ! -f $CARDO_SECRET_FILE || ! -r $CARDO_SECRET_FILE ]] ||
       ! [[ $(<"$CARDO_SECRET_FILE") =~ ^[a-f0-9]{64}$ ]]; then
      echo "Expected a private file with one 32-byte hex credential." >&2
      exit 1
    fi
    "${compose[@]}" up --build --detach --wait --wait-timeout 120
    echo "Cardo trial ready on 127.0.0.1:$port. Connect your protected HTTPS proxy for $origin."
    ;;
  ps) "${compose[@]}" ps --all ;;
  stop) "${compose[@]}" stop ;;
  *) echo "Choose up, ps or stop." >&2; exit 2 ;;
esac
