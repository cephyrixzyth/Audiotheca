# Audiotheca

Self-hosted organizer for large audio-software and sample libraries, with a built-in studio. This image runs the web UI (nginx) and the API engine together in one container.

- **Scan and identify:** walks VST, sample and installer folders, works out vendors and products from filenames, PE headers, NFO/readme text and archive listings, with an optional AI lookup for stubborn unknowns.
- **Peek inside archives** (`.rar`, `.7z`, `.iso`, `.zip`) without extracting them.
- **Strict duplicate matching** by product identity and hash, plus acoustic near-duplicates (re-encoded, trimmed or padded copies of the same audio).
- **Plan a vendor layout** and approve moves by section or by item. Dry run is the default and nothing is permanently deleted: suspected duplicates go to a review folder.
- **Studio:** a multitrack DAW, two DJ decks with a club mixer and MIDI learn, and walkable 3D listening rooms (WebXR headsets too), working straight from your library.
- Security checks (malware heuristics, optional ClamAV), space recovery, scheduled scans with notifications, and an undo ledger for every move.

Website: https://chrisjrovira.com/Audiotheca/ · Source, docs and desktop builds: https://github.com/cephyrixzyth/Audiotheca

## Tags

- `latest`: the newest release
- `X.Y.Z`: a specific release, for example `1.11.0`

This image is a digest-verified copy of `ghcr.io/cephyrixzyth/audiotheca`.

## Run

```bash
docker run -d --name audiotheca \
  -p 4211:443 -p 4210:80 \
  -v /path/to/appdata:/data \
  -v /path/to/library:/library:ro \
  -e AUDIOTHECA_API_TOKEN="$(openssl rand -hex 32)" \
  -e AUDIOTHECA_PROXY_SECRET="$(openssl rand -hex 32)" \
  -e AUDIOTHECA_HOME=/data \
  -e AUDIOTHECA_LIBRARY_ROOT=/library \
  -e AUDIOTHECA_LIBRARY_ROOTS=/library \
  -e AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP=1 \
  -e AUDIOTHECA_TLS_HOSTNAMES=192.168.1.10 \
  -e PUID=99 -e PGID=100 -e UMASK=000 \
  --restart unless-stopped \
  cephyrixzyth/audiotheca:latest
```

Open `https://<server>:4211` and accept the self-signed certificate once (it is created in `/data/tls` on first start). Plain HTTP stays on port 4210. Studio recording, MIDI, audio-output choice, VR and the DJ key lock only work over HTTPS. Mount the library read-only for dry runs and read/write when you want Audiotheca to move files.

| Setting | What it does |
| --- | --- |
| `/data` | Reports, scan cache, feedback and the TLS certificate |
| `/library` | The library to scan |
| `AUDIOTHECA_API_TOKEN`, `AUDIOTHECA_PROXY_SECRET` | Required; two different long random strings |
| `AUDIOTHECA_TLS_HOSTNAMES` | Server IPs and hostnames for the self-signed certificate |
| `AUDIOTHECA_TLS_CERT`, `AUDIOTHECA_TLS_KEY` | Use your own certificate instead |
| `AUDIOTHECA_HTTPS_REDIRECT` | `1` sends plain HTTP visitors to HTTPS (set `AUDIOTHECA_HTTPS_PORT` to the host port) |
| `AUDIOTHECA_HTTPS` | `0` turns HTTPS off |
| `PUID`, `PGID`, `UMASK` | Owner and mask of files Audiotheca writes or moves |
| `SEARXNG_URL` | Optional SearXNG instance for vendor research |

Behind a reverse proxy such as Nginx Proxy Manager, forward to port 4210 with websockets on and let the proxy hold the certificate.

On Unraid, install **Audiotheca** from the Apps tab. Docker Compose files with SearXNG and ClamAV are in [`deploy/unraid`](https://github.com/cephyrixzyth/Audiotheca/tree/main/deploy/unraid).

## License

Audiotheca's own code is AGPL-3.0-or-later. Source for every release is on GitHub.
