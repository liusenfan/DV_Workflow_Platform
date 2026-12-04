#!/bin/sh
set -eu
umask 077
deploy_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
app_root=$(dirname "$deploy_dir")
if [ -f "$deploy_dir/.env" ]; then
  set -a
  . "$deploy_dir/.env"
  set +a
fi
: "${WORKBENCH_SOURCE:=$app_root/base}"
: "${WORKBENCH_AGENT_CORE:=$app_root/fastone-monitor}"
: "${WORKBENCH_CONFIG:?Set WORKBENCH_CONFIG}"
: "${WORKBENCH_DB:?Set WORKBENCH_DB}"
: "${WORKBENCH_BINDING_DIR:?Set WORKBENCH_BINDING_DIR}"
: "${WORKBENCH_SAMPLER:?Set WORKBENCH_SAMPLER}"
: "${WORKBENCH_HOST:=127.0.0.1}"
: "${WORKBENCH_DB_PYTHON:=python3}"
export WORKBENCH_SOURCE WORKBENCH_AGENT_CORE WORKBENCH_CONFIG WORKBENCH_DB WORKBENCH_BINDING_DIR WORKBENCH_SAMPLER WORKBENCH_HOST WORKBENCH_DB_PYTHON
test -r "$WORKBENCH_CONFIG/tls/cert.pem"
test -r "$WORKBENCH_CONFIG/tls/key.pem"
test -r "$WORKBENCH_BINDING_DIR/bindings.json" || test -r "$WORKBENCH_CONFIG/bindings.json"
mkdir -p "$WORKBENCH_SAMPLER"
chmod 755 "$WORKBENCH_SAMPLER"
cp "$WORKBENCH_AGENT_CORE/index.html" "$WORKBENCH_SAMPLER/index.html"
exec node "$app_root/fastone-monitor/intranet/server.mjs"
