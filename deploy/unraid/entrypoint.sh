#!/bin/sh
set -e

export AUDIOTHECA_HOME="${AUDIOTHECA_HOME:-/data}"
export AUDIOTHECA_LIBRARY_ROOT="${AUDIOTHECA_LIBRARY_ROOT:-/library}"
export AUDIOTHECA_LIBRARY_ROOTS="${AUDIOTHECA_LIBRARY_ROOTS:-${AUDIOTHECA_LIBRARY_ROOT}}"
export AUDIOTHECA_API_HOST="${AUDIOTHECA_API_HOST:-127.0.0.1}"
export AUDIOTHECA_API_PORT="${AUDIOTHECA_API_PORT:-8787}"
export AUDIOTHECA_NO_RELOAD="${AUDIOTHECA_NO_RELOAD:-1}"
export AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP="${AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP:-1}"
export AUDIOTHECA_PROXY_SECRET="${AUDIOTHECA_PROXY_SECRET:-}"
export PYTHONUNBUFFERED=1

if [ "${AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP}" = "1" ] && [ -z "${AUDIOTHECA_PROXY_SECRET}" ]; then
    echo "AUDIOTHECA_PROXY_SECRET is required when AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP=1" >&2
    exit 1
fi

# Render nginx config so the proxy secret can be injected without baking tokens into JS.
if [ -f /etc/nginx/templates/default.conf.template ]; then
    envsubst '${AUDIOTHECA_PROXY_SECRET}' \
        < /etc/nginx/templates/default.conf.template \
        > /etc/nginx/conf.d/default.conf
elif [ -f /etc/nginx/conf.d/default.conf.template ]; then
    envsubst '${AUDIOTHECA_PROXY_SECRET}' \
        < /etc/nginx/conf.d/default.conf.template \
        > /etc/nginx/conf.d/default.conf
fi

# HTTPS on port 443 (self-signed unless you supply a certificate); see tls-setup.sh.
/usr/local/bin/audiotheca-tls-setup

# Supervise both processes under tini (PID 1). The container exits non-zero when the
# API fails to become ready or either process exits unexpectedly, so the restart policy
# brings the whole app back instead of serving a UI without an API (or the reverse).
API_PID=""
NGINX_PID=""
STOPPING=0

stop_children() {
    for pid in "$NGINX_PID" "$API_PID"; do
        [ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null || true
    done
    for pid in "$NGINX_PID" "$API_PID"; do
        [ -n "$pid" ] && wait "$pid" 2>/dev/null || true
    done
}

on_signal() {
    STOPPING=1
    stop_children
    exit 0
}

trap on_signal TERM INT

# A restore queued with "python -m audiotheca.backups restore --next-start" runs before the API opens its data.
/usr/local/bin/run-as-user python -m audiotheca.backups apply-pending \
    || echo "Queued backup restore failed; starting with the current data" >&2

# Drop root for the API: files it creates or moves on the shares get PUID:PGID.
/usr/local/bin/run-as-user python -m api.server &
API_PID=$!

READY_TIMEOUT="${AUDIOTHECA_READY_TIMEOUT_S:-90}"
i=0
until curl -sf --max-time 5 "http://127.0.0.1:${AUDIOTHECA_API_PORT}/api/health" >/dev/null 2>&1; do
    if ! kill -0 "$API_PID" 2>/dev/null; then
        status=0
        wait "$API_PID" 2>/dev/null || status=$?
        echo "Audiotheca API exited during startup (status ${status})" >&2
        exit "$([ "$status" -ne 0 ] && echo "$status" || echo 1)"
    fi
    i=$((i + 1))
    if [ "$i" -ge "$READY_TIMEOUT" ]; then
        # A slow first start (large appdata, slow disks) is not a failure: serve the UI
        # and keep supervising. The container still stops if the API process exits.
        echo "Audiotheca API not ready after ${READY_TIMEOUT}s; starting the web UI anyway" >&2
        break
    fi
    sleep 1 &
    wait $!
done

nginx -g 'daemon off;' &
NGINX_PID=$!

while kill -0 "$API_PID" 2>/dev/null && kill -0 "$NGINX_PID" 2>/dev/null; do
    sleep 2 &
    wait $!
done

[ "$STOPPING" = 1 ] && exit 0
if kill -0 "$API_PID" 2>/dev/null; then
    echo "nginx exited unexpectedly; stopping the API" >&2
else
    echo "Audiotheca API exited unexpectedly; stopping nginx" >&2
fi
stop_children
exit 1
