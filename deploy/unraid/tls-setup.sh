#!/bin/sh
# Prepare HTTPS for the Audiotheca nginx front end.
#
# Writes nginx snippets into /etc/nginx/audiotheca/ that the server block includes:
#   server-tls.conf       listen 443 ssl + certificate paths (when HTTPS is on)
#   server-redirect.conf  send plain-HTTP browsers to HTTPS (when the redirect is on)
#
# Certificate: AUDIOTHECA_TLS_CERT / AUDIOTHECA_TLS_KEY if both files exist, otherwise a
# self-signed certificate kept in AUDIOTHECA_TLS_DIR (created on first start, renewed
# when it is close to expiry or when AUDIOTHECA_TLS_HOSTNAMES changes).
#
# Settings (all optional):
#   AUDIOTHECA_HTTPS=1               0 turns HTTPS off (port 80 only, as before)
#   AUDIOTHECA_TLS_DIR=/data/tls     where the self-signed certificate is kept
#   AUDIOTHECA_TLS_CERT / _KEY       your own certificate and key (PEM)
#   AUDIOTHECA_TLS_HOSTNAMES=        extra names/IPs for the self-signed certificate,
#                                    comma separated (e.g. 192.168.1.10,tower.local)
#   AUDIOTHECA_HTTPS_REDIRECT=0      1 redirects http:// requests to https://
#   AUDIOTHECA_HTTPS_PORT=443        the host port HTTPS is published on (for the redirect)
#
# Requests from the container itself (health checks) are never redirected.
set -eu

SNIPPETS="${AUDIOTHECA_NGINX_SNIPPETS:-/etc/nginx/audiotheca}"
mkdir -p "$SNIPPETS"
rm -f "$SNIPPETS/server-tls.conf" "$SNIPPETS/server-redirect.conf"

case "$(printf '%s' "${AUDIOTHECA_HTTPS:-1}" | tr '[:upper:]' '[:lower:]')" in
    0|false|no|off)
        echo "Audiotheca: HTTPS is off (AUDIOTHECA_HTTPS=${AUDIOTHECA_HTTPS})"
        exit 0
        ;;
esac

TLS_DIR="${AUDIOTHECA_TLS_DIR:-/data/tls}"
CERT="${AUDIOTHECA_TLS_CERT:-}"
KEY="${AUDIOTHECA_TLS_KEY:-}"

if [ -n "$CERT" ] || [ -n "$KEY" ]; then
    if [ ! -r "$CERT" ] || [ ! -r "$KEY" ]; then
        echo "Audiotheca: AUDIOTHECA_TLS_CERT and AUDIOTHECA_TLS_KEY must both point to readable files" >&2
        exit 1
    fi
    echo "Audiotheca: HTTPS using the certificate at $CERT"
else
    CERT="$TLS_DIR/audiotheca.crt"
    KEY="$TLS_DIR/audiotheca.key"
    MARKER="$TLS_DIR/audiotheca.names"

    # Names the certificate covers: localhost and the container name, plus whatever the
    # user lists (the NAS IP and hostname are what browsers will use). The container's
    # own hostname is left out on purpose: it changes on every recreate, which would
    # mint a new certificate (and a new browser warning) after each update.
    SAN="DNS:localhost,DNS:audiotheca,IP:127.0.0.1"
    OLD_IFS=$IFS
    IFS=','
    for name in ${AUDIOTHECA_TLS_HOSTNAMES:-}; do
        name="$(printf '%s' "$name" | tr -d ' ')"
        [ -z "$name" ] && continue
        if printf '%s' "$name" | grep -Eq '^[0-9]+(\.[0-9]+){3}$|:'; then
            SAN="$SAN,IP:$name"
        else
            SAN="$SAN,DNS:$name"
        fi
    done
    IFS=$OLD_IFS

    regenerate=0
    if [ ! -s "$CERT" ] || [ ! -s "$KEY" ]; then
        regenerate=1
    elif [ -f "$MARKER" ]; then
        # Only renew certificates this script made; never touch one the user dropped in.
        if [ "$(cat "$MARKER")" != "$SAN" ]; then
            regenerate=1
        elif ! openssl x509 -checkend 2592000 -noout -in "$CERT" >/dev/null 2>&1; then
            regenerate=1
        fi
    fi

    if [ "$regenerate" = 1 ]; then
        mkdir -p "$TLS_DIR"
        umask 077
        openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 825 \
            -keyout "$KEY.tmp" -out "$CERT.tmp" \
            -subj "/CN=Audiotheca" \
            -addext "subjectAltName=$SAN" \
            -addext "basicConstraints=critical,CA:FALSE" \
            -addext "keyUsage=critical,digitalSignature,keyEncipherment" \
            -addext "extendedKeyUsage=serverAuth" >/dev/null 2>&1
        mv "$KEY.tmp" "$KEY"
        mv "$CERT.tmp" "$CERT"
        chmod 600 "$KEY"
        chmod 644 "$CERT"
        printf '%s' "$SAN" > "$MARKER"
        echo "Audiotheca: created a self-signed HTTPS certificate for $SAN in $TLS_DIR"
    else
        echo "Audiotheca: HTTPS using the certificate in $TLS_DIR"
    fi
fi

cat > "$SNIPPETS/server-tls.conf" <<EOF
listen 443 ssl;
ssl_certificate $CERT;
ssl_certificate_key $KEY;
ssl_protocols TLSv1.2 TLSv1.3;
ssl_prefer_server_ciphers off;
ssl_session_cache shared:audiotheca_tls:10m;
ssl_session_timeout 1d;
EOF

case "$(printf '%s' "${AUDIOTHECA_HTTPS_REDIRECT:-0}" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|on)
        port="${AUDIOTHECA_HTTPS_PORT:-443}"
        if ! printf '%s' "$port" | grep -Eq '^[0-9]+$'; then
            echo "Audiotheca: AUDIOTHECA_HTTPS_PORT must be a port number" >&2
            exit 1
        fi
        target='https://$host'
        [ "$port" != 443 ] && target="https://\$host:$port"
        cat > "$SNIPPETS/server-redirect.conf" <<EOF
if (\$audiotheca_redirect_https) {
    return 308 $target\$request_uri;
}
EOF
        echo "Audiotheca: redirecting http:// to HTTPS on port $port"
        ;;
esac
