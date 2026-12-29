# Audiotheca on Unraid

Production Docker stack: **API** (FastAPI + scan engine) + **UI** (nginx + Vite build) + **SearXNG** (vendor research), with optional **ClamAV** / **VPN** profiles.

Designed for Unraid 6.x/7.x where the audio library lives on local array paths (`/mnt/user/...`), not over SMB from a PC.

Main project docs: [README](../../README.md) · Engine **11.0.0** · Web UI **1.13.0**

## Community Applications

Once listed, install from **Apps** → search **Audiotheca**. Template location and requirements: [COMMUNITY-APPS.md](COMMUNITY-APPS.md).

## Add Container (self-build)

Unraid **Docker → Add Container** needs a single image and a user template.

### 1. Copy the repo to Unraid

```bash
# Example: clone or copy to appdata
cd /mnt/user/appdata
git clone <your-repo-url> audiotheca-src
# or: cp -r /path/from/PC/audiotheca /mnt/user/appdata/audiotheca-src
```

### 2. Build the image

```bash
cd /mnt/user/appdata/audiotheca-src
bash deploy/unraid/build-image.sh
# tags: audiotheca/unraid:latest and audiotheca/unraid:<version from tauri.conf.json>
```

### 3. Install the Docker template

```bash
bash deploy/unraid/install-template.sh
```

This copies `my-audiotheca.xml` → `/boot/config/plugins/dockerMan/templates-user/audiotheca.xml` and the icon.

### 4. Add the container in the UI

1. **Docker** tab → **Add Container**
2. Template dropdown → **Audiotheca**
3. Confirm paths:
   - **Appdata** → `/mnt/user/appdata/audiotheca`
   - **Library** → `/mnt/user/media/_audio` (your local array path)
4. Ports: **WebUI (HTTPS)** `4211`, **WebUI (HTTP)** `4210`
5. Set **AUDIOTHECA_TLS_HOSTNAMES** to your server's IP and hostname (e.g. `192.168.1.10,tower.local`)
6. **Apply**

Open `https://<unraid-ip>:4211` and accept the certificate warning once (see [HTTPS](#https)). `http://<unraid-ip>:4210` redirects there.

**Updating an existing container:** Unraid keeps your old settings, so the new HTTPS port is not added for you. Edit the container → **Add another Path, Port, Variable…** → Port, container port `443`, host port `4211`, then (optionally) add the variables `AUDIOTHECA_TLS_HOSTNAMES`, `AUDIOTHECA_HTTPS_REDIRECT=1` and `AUDIOTHECA_HTTPS_PORT=4211`, and change the WebUI link to `https://[IP]:[PORT:4211]/`.

The all-in-one image runs nginx (UI) and the FastAPI engine in one container (`deploy/unraid/Dockerfile`).

## Docker Compose (optional)

For multi-container (API + UI + SearXNG), use Compose instead:
2. Copy this folder to e.g. `/mnt/user/appdata/audiotheca/compose/`.
3. Copy `.env.example` → `.env` and set `LIBRARY_HOST_PATH` to your **local** share path.
4. Create appdata: `mkdir -p /mnt/user/appdata/audiotheca`
5. Build and start:

```bash
cd /mnt/user/appdata/audiotheca/compose
docker compose up -d --build
```

6. Open `https://<unraid-ip>:4211` (or `http://<unraid-ip>:4210`) in a browser on your LAN. SearXNG is on `http://127.0.0.1:8081` on the Unraid host (localhost only).

## HTTPS

nginx serves the UI on HTTPS (container port `443`, host `4211` by default) next to plain HTTP (`80`, host `4210`). Browsers only allow microphone recording, MIDI input, audio-output selection, WebXR/VR and the DJ key lock on HTTPS pages (or `localhost`), so use the HTTPS address for Studio and DJ work.

- **Certificate:** on first start the container creates a self-signed certificate in `<appdata>/tls/` (`audiotheca.crt` / `audiotheca.key`), valid for 825 days and renewed automatically 30 days before it expires. It covers `localhost`, `audiotheca` and every name or IP in `AUDIOTHECA_TLS_HOSTNAMES`; changing that list makes a new one. The browser warns once per certificate. To skip the warning on every device, import `audiotheca.crt` into the OS or browser trust store.
- **Your own certificate** (e.g. from your router, Let's Encrypt via DNS challenge, or a local CA): either set `AUDIOTHECA_TLS_CERT` / `AUDIOTHECA_TLS_KEY` to PEM files inside the container, or replace `audiotheca.crt` / `audiotheca.key` in `<appdata>/tls/` and delete `audiotheca.names` there so the container never regenerates them.
- **Redirect:** `AUDIOTHECA_HTTPS_REDIRECT=1` sends `http://` visitors to `https://<host>:AUDIOTHECA_HTTPS_PORT` (keep that equal to the published HTTPS port). Health checks from inside the container are never redirected.
- **Off switch:** `AUDIOTHECA_HTTPS=0` serves HTTP only, as before.
- **Behind your own reverse proxy** (Nginx Proxy Manager, SWAG, Traefik): proxy to the plain HTTP port and let the proxy terminate TLS; the API marks the session cookie `Secure` whenever the proxy sends `X-Forwarded-Proto: https`. See [Nginx Proxy Manager](#nginx-proxy-manager).

### Nginx Proxy Manager

To reach Audiotheca at a domain such as `https://audiotheca.example.com` with a real certificate:

1. Point the name at your proxy (a DNS record, or a local DNS entry on your router/Pi-hole for LAN-only use).
2. In Nginx Proxy Manager → **Hosts → Proxy Hosts → Add Proxy Host**:
   - **Domain Names:** `audiotheca.example.com`
   - **Scheme:** `http`, **Forward Hostname / IP:** the Unraid IP (or the container name `Audiotheca` when both share a custom Docker network), **Forward Port:** `4210` (or `80` on a shared network)
   - Turn on **Websockets Support** (scan progress streams over a WebSocket) and **Block Common Exploits**
3. **SSL** tab: request a new Let's Encrypt certificate (use a DNS challenge if the name is not reachable from the internet), and turn on **Force SSL** and **HTTP/2 Support**.
4. **Advanced** tab (large uploads and long scans):

   ```nginx
   client_max_body_size 32m;
   proxy_read_timeout 3600s;
   proxy_send_timeout 3600s;
   ```

With a proxy in front, `AUDIOTHECA_HTTPS_REDIRECT` can stay `0`; keep the built-in HTTPS port only if you also want direct access without the proxy.

## Volume mappings

| Host (Unraid) | Container | Purpose |
|---------------|-----------|---------|
| `/mnt/user/appdata/audiotheca` | `/data` | `AUDIOTHECA_HOME` — reports, scan cache, API token, feedback JSON |
| `/mnt/user/.../_software/_audio` | `/library` | Audio library. Read-only by default, which allows scans and previews; set Access Mode to Read/Write for staging, restructure, import and other live actions. The app shows a banner while the library is read-only. |

The API reads `AUDIOTHECA_LIBRARY_ROOTS=/library` inside the container. The UI picks up the same path from `/api/security/library-roots`.

## Services

| Service | Port | Notes |
|---------|------|-------|
| `ui` | 4210 (default) | Browser entry point; proxies `/api` to the API container |
| `api` | internal `:8787` | Not published to the host by default; UI nginx proxies `/api/` |
| `searxng` | 8081 (localhost) | Vendor research / WEB-SPDR — starts with the default stack |
| `clamav` | 3310 (localhost) | Optional — `docker compose --profile clamav up -d` |
| `gluetun` | 8081 (localhost) in VPN mode | VPN sidecar — VPN mode only (`docker-compose.vpn.yml`) |
| `audiotheca` | 4210 in all-in-one mode | API + UI in one container — all-in-one mode only (`docker-compose.single.yml`) |

## Modes

Pick one mode. Each runs exactly one API against the appdata folder and gives each host port one owner. The mode files need Docker Compose v2.24 or newer (`docker compose version`); Unraid's Compose Manager plugin and current Docker Desktop include it.

| Mode | Command | What runs |
|------|---------|-----------|
| Direct (default) | `docker compose up -d --build` | `api`, `ui`, `searxng`, `valkey` |
| VPN | `docker compose -f docker-compose.yml -f docker-compose.vpn.yml up -d --build` | Same `api` and `searxng`, sharing `gluetun`'s network; `ui` proxies to `gluetun:8787` |
| All-in-one | `docker compose -f docker-compose.yml -f docker-compose.single.yml up -d --build` | `audiotheca` (API + UI), `searxng`, `valkey` |

Check the rendered configuration of all three with placeholder values (needs Docker):

```bash
python check_compose_modes.py
```

### Switching modes

Appdata (`APPDATA_PATH`), the library mount and the API token are the same in every mode, so switching keeps reports, settings and receipts. Stop the current mode with the same `-f` files you started it with, then start the new one:

```bash
docker compose -f docker-compose.yml -f docker-compose.vpn.yml down   # leaving VPN mode
docker compose up -d                                                  # direct mode
docker compose ps                                                     # one api (or one audiotheca), one searxng
```

Before starting another mode, confirm `docker compose ps` lists no API from the previous one, and do not start a scan while switching.

## Optional profiles

**ClamAV** (Security tab deep scans):

```bash
docker compose --profile clamav up -d --build
```

**VPN** (DKR-TUN): see [Modes](#modes) and **[SMOKE-VPN.md](SMOKE-VPN.md)** for wiring-only and live VPN smoke steps (no credentials in the repo).

**Space recovery** (one-shot hardlink/bloat report):

```bash
docker compose --profile space-recovery run --rm space-recovery
```

Reports land under appdata: `/mnt/user/appdata/audiotheca/dedupe_reports/`.

## Environment

See `.env.example`. Key variables:

- `LIBRARY_HOST_PATH` — your array path (e.g. `/mnt/user/media/_audio`)
- `LIBRARY_CONTAINER_PATH` — leave as `/library` unless you change volume targets
- `APPDATA_PATH` — persistent config and reports
- `AUDIOTHECA_API_TOKEN` — **required** fixed bearer (server-side / never in the JS bundle)
- `AUDIOTHECA_PROXY_SECRET` — **required** shared secret for opaque HttpOnly session minting via nginx
- `UI_HTTPS_PORT` — host port for HTTPS (default `4211`); `AUDIOTHECA_TLS_HOSTNAMES`, `AUDIOTHECA_HTTPS_REDIRECT` and `AUDIOTHECA_HTTPS` as described under [HTTPS](#https)
- `SEARXNG_URL` — in-compose URL for the API (`http://searxng:8080`); host UI is `127.0.0.1:${SEARXNG_PORT:-8081}`

## Accounts and sign-in

Audiotheca can give each person their own sign-in, settings and Studio projects.

- Until an account exists the web UI works as before (one shared workspace) and shows **Set up sign-in** in the top bar. Use it to create the admin account; your current settings move into it.
- Once any account exists, everyone opening the web UI signs in first. Admins add people under the account menu → **People and access** (name, username, password, Member or Admin), can set a new password for someone, block their sign-in or delete them.
- **Members** can browse, scan, preview and use the Studio. Live changes to the library (moves, deletes, quarantine, shred, live runs) and changing library folders need an **Admin**.
- Each person's settings (theme, layouts, Studio preferences and the rest) follow them to any browser. In the Studio, **File → Save to your account** keeps a project on the server and **Open from your account** lists them; only that person can open them. Projects are stored in `appdata/dedupe_reports/accounts/projects/`, users and sessions in `appdata/dedupe_reports/accounts/accounts.sqlite3` (passwords hashed with scrypt, only hashes of session ids are stored). The project limit is `AUDIOTHECA_MAX_PROJECT_MB` (default 2048 MiB). The bundled nginx allows up to 2048 MiB on project and bounce uploads and 32 MiB elsewhere. Check any upstream proxy for smaller request limits and timeouts. Uploads stream to disk. Allow space for the new file alongside the saved project.
- To have the admin created on first start instead, set `AUDIOTHECA_ADMIN_USERNAME` and `AUDIOTHECA_ADMIN_PASSWORD` (only used while no account exists). `AUDIOTHECA_REQUIRE_LOGIN=1` makes the UI ask for sign-in even before then. If the instance is reachable from the internet, create the admin straight after upgrading, or use these variables.
- **Setup code.** Until the first admin exists, creating it from a browser asks for a one-time code printed in the container log, so a stranger who reaches the page first cannot take the admin account: `docker logs audiotheca 2>&1 | grep -i "setup code"` (or the container's Logs view in Unraid). The code is kept in `appdata/dedupe_reports/accounts/setup-code` until the admin is created, then deleted. `AUDIOTHECA_SETUP_CODE` sets your own code; `AUDIOTHECA_SETUP_CODE_REQUIRED=0` turns the check off. The desktop app never asks for it.
- **Sign-in pauses.** After `AUDIOTHECA_LOGIN_ATTEMPTS` failed passwords (default 10) within `AUDIOTHECA_LOGIN_LOCKOUT_SECONDS` (default 300), sign-in to that account pauses until the oldest failures age out. Pauses are per account, so one person's typos never lock anyone else out; the sign-in form warns when three or fewer tries are left and says how long a pause lasts. A looser guard pauses one address after five times that many failures across any accounts. `AUDIOTHECA_LOGIN_LOCKOUT=0` turns pauses off.
- **Language.** Everyone picks their own language under System → Environment → Workspace setup → Language, and it follows their account. An admin sets the default there for the sign-in page and for anyone who hasn't picked one; `AUDIOTHECA_DEFAULT_LANGUAGE` (for example `de-DE` or `es-MX`) sets it before an admin does. Shipped: English (US, UK), Spanish (Spain, Mexico), French (France, Canada), German, Italian, Portuguese (Brazil, Portugal), Dutch, Polish, Swedish, Japanese, Korean and Chinese (Simplified, Traditional). The menus, top bar, sign-in, account, settings, search and tour are translated; other pages still show English for now. The choice is saved in `appdata/dedupe_reports/accounts/server-settings.json`.
- **Behind Nginx Proxy Manager or another reverse proxy**, set `AUDIOTHECA_TRUSTED_PROXIES` to its address or network (for example `172.16.0.0/12` for Docker networks, or the NPM host's LAN address) so sign-in limits and the audit log see each visitor's own address instead of the proxy's.
- Signed-in sessions last `AUDIOTHECA_SESSION_TTL_S` (default 30 days). Changing a password signs that account out everywhere else.
- Forgot a password and no admin can sign in? From the Unraid console or a shell: `docker exec -it -u 99:100 audiotheca python -m api.accounts set-password <username>` (use your PUID:PGID; `list` shows the accounts). It also unblocks that account.

## Backups

Audiotheca backs up its own data automatically: accounts and sign-in data, settings, schedules, library marks, decisions, feedback, ledgers, Studio projects saved to accounts, job history and scan reports. Backups do not traverse library roots. Account projects can embed audio and UCS undo data can include complete original WAV files. Protect these archives as carefully as the source material.

- An admin sets it up under **System → Automation → Backups**: on or off, when to run (cron, same format as scheduled scans; default every night at 03:30 in the server’s time zone), the folder and how many to keep (default 7; older ones are deleted). **Back up now** makes one on the spot, and each backup can be downloaded or deleted there. Members don't see the tab.
- Backups go to `/data/backups` (appdata) unless you choose another folder. A different disk is safer: map a share such as `/mnt/user/backups/audiotheca` to `/backups` and either type `/backups` as the folder or set `AUDIOTHECA_BACKUP_DIR=/backups`. The folder can't be inside the data folder or a library folder.
- Each backup is one zip, readable only by its owner, because it holds password hashes, the API token and signing keys. Databases are copied with SQLite's own backup, so a backup taken while the app is busy is still whole. Caches that rebuild themselves are left out.
- If a scheduled backup fails, a notification goes to your notification targets (can be turned off). The schedule needs the scheduler on (`AUDIOTHECA_SCHEDULER`, on by default).
- **Verify** in the Backups tab rehearses a restore to private temporary storage. It checks the manifest, file sizes, ZIP payloads and SQLite databases. Let the rehearsal finish and review component sizes and target paths. Only restore archives you trust. Legacy archives that report omissions are rejected.
- **Restore** with the command for your installation below. Replace the example container name or Compose service if necessary. Set the archive path to its location inside the container. Keep enough free space beside each target for staging. Ensure external account and marks paths are mounted and writable.

For the all-in-one container run

```sh
docker exec audiotheca run-as-user python -m audiotheca.backups restore --next-start /data/backups/NAME.zip
docker restart audiotheca
```

For split Compose deployments run

```sh
docker compose exec api run-as-user python -m audiotheca.backups restore --next-start /data/backups/NAME.zip
docker compose restart api
```

Both entrypoints check the queued archive before serving requests. The old data remains in dated `.before-restore-*` paths. Check `/data/restore-result.json` for the outcome. A failed request remains in `/data/restore-pending.json` and blocks startup. Correct the source archive or, with the container stopped, move the pending request aside to cancel it. If `restore-in-progress.json` exists, keep the service stopped and recover all the original paths recorded there before clearing the journal. Keep an independent copy during recovery.

Outside Docker, use `python -m audiotheca.backups verify NAME.zip`, stop the application, then run `python -m audiotheca.backups restore NAME.zip`. The CLI also supports `list` and `create`.

## Security

- API binds `0.0.0.0` inside the Docker network only and is **not published** to the host by default.
- Expose the UI port to LAN (nginx proxies `/api/`). Do not publish API port `8787` unless debugging.
- Set strong `AUDIOTHECA_API_TOKEN` and `AUDIOTHECA_PROXY_SECRET` in `.env` (and in the Unraid Add Container template).
- Every response carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN` and a `Permissions-Policy` that leaves only the microphone (Studio recording), MIDI and fullscreen to the app itself. Sign-in requests over 64 KB are refused.
- The UI nginx injects the proxy secret so `/api/auth/session` can set an **opaque HttpOnly** cookie — the long-lived bearer is never baked into the JS bundle or stored in the cookie value.
- Token bootstrap (`GET /api/auth/token`) is disabled in the default compose (`AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP=1`).
- The API runs as `PUID:PGID` (default `99:100`, nobody:users) with `UMASK=000`, so staged, quarantined and moved files stay editable over SMB. Only the appdata folder is chowned at startup; the library is never touched. `PUID=0` restores root.
- In the all-in-one image the API binds `127.0.0.1` and port `8787` is no longer exposed; nginx is the only entry point.
- To gate quarantine, delete, shred and live execution, set `AUDIOTHECA_REQUIRE_ADMIN=1` and `AUDIOTHECA_ADMIN_TOKEN`; the Security panel asks for the admin token before those actions run.
- Desktop and dev installs reject requests whose `Host` is not loopback, an IP address or listed in `AUDIOTHECA_ALLOWED_HOSTS` (DNS-rebinding protection). The legacy `?token=` query credential is off unless `AUDIOTHECA_ALLOW_QUERY_TOKEN=1`.
- For reverse proxy (Nginx Proxy Manager / SWAG): proxy to `ui:80`, enable WebSocket upgrade for scan progress, and prefer proxy auth.

## Smoke test

```bash
# UI (includes proxied /api/)
curl -sf http://127.0.0.1:4210/ | head
# Same over HTTPS (-k: the certificate is self-signed)
curl -sfk https://127.0.0.1:4211/api/health
# Direct bearer still works for scripting; the browser uses a session cookie instead.
curl -sf -H "Authorization: Bearer $AUDIOTHECA_API_TOKEN" \
  http://127.0.0.1:4210/api/security/library-roots | jq .
# Session via nginx proxy secret (opaque cookie — not the API token):
curl -sf -c - -X POST http://127.0.0.1:4210/api/auth/session | head
```

Start a dry-run scan from the **Scan** tab; progress streams over WebSocket at `/api/jobs/{id}/events?ticket=…`.

To debug the API on the host, temporarily add under the `api` service:

```yaml
ports:
  - "${API_PORT:-4211}:8787"
```

## Run tests in the API image

```bash
docker compose run --rm --no-deps api pytest tests/ -q
```

## Community Applications template

`my-audiotheca.xml` is a full Unraid **Add Container** template. Install with `install-template.sh` (see above) or copy manually to `/boot/config/plugins/dockerMan/templates-user/audiotheca.xml`.

## Windows Docker Desktop

Do not set `LIBRARY_HOST_PATH` to a mapped drive letter (`Z:/_software/_audio`). Docker parses `:` as a volume separator and errors with `invalid volume specification`.

Use a UNC path instead, and add that share under **Docker Desktop → Settings → Resources → File sharing**:

```
LIBRARY_HOST_PATH=//nas-host/share/_software/_audio
```

`.\start-local.ps1` converts `Z:/...` to UNC automatically. Extra Compose profiles (`vpn`, `space-recovery`) are not started unless you pass them yourself.

## Windows dev vs Unraid

| Layout | UI | API |
|--------|-----|-----|
| Windows + Tauri dev | Vite `:5173` | `:8787` localhost |
| Unraid Docker | nginx `:4211` (HTTPS) / `:4210` (HTTP) | internal `:8787` (proxied at `/api`) |

Both layouts share the same API and UI codebase; library root comes from env on Unraid and from `Z:\` defaults on Windows.
