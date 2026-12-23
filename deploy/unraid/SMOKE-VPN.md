# Gluetun VPN smoke test (DKR-TUN)

Optional smoke steps for **VPN mode** (`docker-compose.vpn.yml` layered on the direct stack). No live VPN credentials belong in the repo — use your own `.env` on the host.

## Prerequisites

- Docker Compose v2 on the Unraid host (or dev machine with this repo)
- Copy `deploy/unraid/.env.example` → `.env` and set library/appdata paths
- VPN provider account (Gluetun supports many providers — see [Gluetun wiki](https://github.com/qdm12/gluetun-wiki))

## Configure VPN (host `.env` only)

Add to `deploy/unraid/.env` (never commit real values):

```bash
VPN_SERVICE_PROVIDER=your_provider   # e.g. mullvad, nordvpn, private internet access
VPN_TYPE=openvpn                       # or wireguard per provider docs
OPENVPN_USER=your_username
OPENVPN_PASSWORD=your_password
SERVER_COUNTRIES=United States         # optional filter
FIREWALL_OUTBOUND_SUBNETS=172.16.0.0/12,192.168.0.0/16
```

## Smoke without a real VPN (compose wiring only)

Verifies the mode renders and Gluetun starts (it exits if credentials are missing — that is expected):

```bash
cd deploy/unraid
python check_compose_modes.py
VPN="-f docker-compose.yml -f docker-compose.vpn.yml"
docker compose $VPN config --quiet
docker compose $VPN up -d gluetun
docker compose $VPN ps gluetun
docker compose $VPN logs gluetun --tail 30
docker compose $VPN down
```

Pass criteria for wiring-only smoke:

- `check_compose_modes.py` prints `[OK] vpn` (one API on the appdata folder, one owner per host port, full API environment with `SEARXNG_URL=http://127.0.0.1:8080`)
- `gluetun` appears in `docker compose ps` before the credential failure
- Logs mention the VPN provider settings (not "compose file missing")

## Smoke with VPN (API + SearXNG through the tunnel)

Run this only against an authorized test install with your own VPN account in `.env`. Stop direct mode first so the same API is recreated inside Gluetun's network:

```bash
cd deploy/unraid
docker compose down
docker compose -f docker-compose.yml -f docker-compose.vpn.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.vpn.yml ps
```

`ps` should list one `api`, one `searxng`, `gluetun`, `ui` and `valkey`. The UI proxy reaches the API at `gluetun:8787`; the API reaches SearXNG at `127.0.0.1:8080` inside the shared network namespace. Appdata, the library mount and the API token are the same as in direct mode.

Check:

1. UI at `http://<host>:${UI_PORT:-4210}` loads and `/api/health` answers through it (the UI container is **not** on the VPN; only `api` and `searxng` share Gluetun's network)
2. `docker compose -f docker-compose.yml -f docker-compose.vpn.yml exec api curl -s https://ifconfig.io` shows the VPN exit address
3. Environment tab → orchestration → **NET-SAFE** or spec invoke **DKR-TUN** shows the compose probe with `has_gluetun: true`
4. SearXNG reaches its Valkey cache from inside Gluetun's network (Gluetun's DNS must resolve `valkey`; check the SearXNG logs)

Teardown and return to direct mode:

```bash
docker compose -f docker-compose.yml -f docker-compose.vpn.yml down
docker compose up -d
```

## Related

- [Unraid README](README.md) — profiles table
- [audiotheca/dkr_tun.py](../../audiotheca/dkr_tun.py) — live compose probe for Environment / spec catalog
- Spec code **DKR-TUN** in [SPEC_CATALOG.md](../../docs/SPEC_CATALOG.md)
