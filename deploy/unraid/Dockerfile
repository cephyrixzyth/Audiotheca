# syntax=docker/dockerfile:1
# Audiotheca all-in-one — API + nginx UI (Unraid Add Container)
# Web UI / API 1.12.0 · Engine 11.0.0

ARG PYTHON_VERSION=3.13
ARG AUDIOTHECA_VERSION=1.12.0
ARG ENGINE_VERSION=11.0.0
FROM node:24-alpine AS ui-build

WORKDIR /app/ui
COPY ui/package.json ui/package-lock.json* ./
RUN npm ci
COPY ui/ .
COPY docs/assets/ /app/docs/assets/

ARG VITE_DEFAULT_LIBRARY_ROOT=/library
ARG AUDIOTHECA_SOURCE_REVISION=unknown
ENV VITE_DEFAULT_LIBRARY_ROOT=${VITE_DEFAULT_LIBRARY_ROOT}
ENV VITE_AUDIOTHECA_SOURCE_REVISION=${AUDIOTHECA_SOURCE_REVISION}
RUN npm run build

FROM python:${PYTHON_VERSION}-slim-bookworm

ARG AUDIOTHECA_VERSION=1.12.0
ARG ENGINE_VERSION=11.0.0
ARG AUDIOTHECA_SOURCE_REVISION=unknown

RUN apt-get update \
    && apt-get install -y --no-install-recommends nginx p7zip-full curl tini clamav gettext-base gosu openssl libchromaprint-tools rclone ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /etc/nginx/sites-enabled/default

WORKDIR /app

COPY requirements.txt .
COPY LICENSE /app/LICENSE
RUN pip install --no-cache-dir -r requirements.txt

COPY audiotheca/ audiotheca/
COPY api/ api/
COPY *.py ./

COPY --from=ui-build /app/ui/dist /usr/share/nginx/html
COPY deploy/unraid/nginx-local.conf.template /etc/nginx/templates/default.conf.template
COPY deploy/unraid/entrypoint.sh /entrypoint.sh
COPY deploy/unraid/run-as-user.sh /usr/local/bin/run-as-user
COPY deploy/unraid/tls-setup.sh /usr/local/bin/audiotheca-tls-setup
RUN chmod +x /entrypoint.sh /usr/local/bin/run-as-user /usr/local/bin/audiotheca-tls-setup
# Official nginx image layout is not used here; entrypoint runs envsubst into conf.d.

LABEL org.opencontainers.image.title="Audiotheca" \
    org.opencontainers.image.description="Audiotheca audio library scanner and organizer (web UI + API engine)" \
    org.opencontainers.image.source="https://github.com/cephyrixzyth/Audiotheca" \
    org.opencontainers.image.revision="${AUDIOTHECA_SOURCE_REVISION}" \
    org.opencontainers.image.licenses="AGPL-3.0-or-later" \
    org.opencontainers.image.url="https://github.com/cephyrixzyth/Audiotheca" \
    org.opencontainers.image.version="${AUDIOTHECA_VERSION}" \
    audiotheca.engine.version="${ENGINE_VERSION}" \
    audiotheca.ui.version="${AUDIOTHECA_VERSION}"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app \
    AUDIOTHECA_HOME=/data \
    AUDIOTHECA_LIBRARY_ROOT=/library \
    AUDIOTHECA_LIBRARY_ROOTS=/library \
    AUDIOTHECA_NO_RELOAD=1 \
    AUDIOTHECA_API_HOST=127.0.0.1 \
    AUDIOTHECA_API_PORT=8787 \
    AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP=1 \
    PUID=99 \
    PGID=100 \
    UMASK=000

# The API listens on loopback only; nginx is the single entry point: HTTP on 80,
# HTTPS on 443 (self-signed certificate in /data/tls unless you supply one).
EXPOSE 80 443

HEALTHCHECK --interval=30s --timeout=10s --start-period=45s --retries=3 \
    CMD curl -f http://127.0.0.1/api/health && curl -sf http://127.0.0.1:8787/api/health

ENTRYPOINT ["/usr/bin/tini", "--", "/entrypoint.sh"]
