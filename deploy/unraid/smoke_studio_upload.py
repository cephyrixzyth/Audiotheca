"""Exercise Studio uploads through both nginx variants without exposing a host port."""

import argparse
import secrets
import subprocess
from contextlib import ExitStack


CHECK = r"""
import httpx, os, sys, time

base = sys.argv[1]
headers = {"Authorization": "Bearer " + os.environ["AUDIOTHECA_API_TOKEN"]}
with httpx.Client(base_url=base, headers=headers, timeout=30, trust_env=False) as client:
    for _ in range(90):
        try:
            if client.get("/api/health").status_code == 200:
                break
        except httpx.HTTPError:
            pass
        time.sleep(1)
    else:
        raise RuntimeError("Proxy never became ready")
    assert client.get("/").status_code == 200
    block = b"u" * 1048576
    def upload():
        for n in range(33):
            if n == 16:
                # The first request is still in progress.
                assert client.get("/api/health").status_code == 200
            yield block
    for endpoint in ("/api/me/projects", "/api/studio/bounces?name=example.wav"):
        r = client.post(endpoint, content=upload())
        assert r.status_code == 200, (endpoint, r.status_code, r.text[:300])
        assert r.json().get("size", r.json().get("bytes")) == 33 * len(block)
        if "projects" in endpoint:
            path = endpoint + "/" + r.json()["id"]
            assert client.put(path, content=upload()).status_code == 200
            assert client.put(path, content=(block for _ in range(35))).status_code == 413
            assert client.get(path + "/file").content == block * 33
    # The general request limit remains in force.
    r = client.post("/api/me/prefs", content=block * 33)
    assert r.status_code == 413, r.status_code
"""


def docker(*args: str) -> str:
    return subprocess.check_output(["docker", *args], text=True, timeout=240).strip()


def smoke(api: str, ui: str | None = None) -> None:
    with ExitStack() as stack:
        network = "studio-" + secrets.token_hex(6)
        docker("network", "create", "--internal", network)
        stack.callback(docker, "network", "rm", network)
        secret = secrets.token_hex(32)

        def start(image: str, alias: str, *opts: str) -> str:
            container = docker("run", "--pull=never", "-d", "--network", network, "--network-alias", alias,
                               "-e", "AUDIOTHECA_PROXY_SECRET=" + secret, *opts, image)
            stack.callback(docker, "rm", "-f", "-v", container)
            return container

        backend = start(api, "backend", "-e", "AUDIOTHECA_API_TOKEN=" + secrets.token_hex(32),
                        "-e", "AUDIOTHECA_MAX_PROJECT_MB=34", "-e", "AUDIOTHECA_ALLOWED_HOSTS=proxy,localhost,127.0.0.1",
                        "-e", "AUDIOTHECA_SCHEDULER=0", "-e", "AUDIOTHECA_LIBRARY_ROOTS=/library",
                        "--tmpfs", "/library:mode=1777,size=128m")
        if ui:
            start(ui, "proxy", "-e", "AUDIOTHECA_API_UPSTREAM=backend:8787")
        docker("exec", backend, "python", "-c", CHECK, "http://proxy" if ui else "http://127.0.0.1")
        print(f"[OK] {api} through {ui or 'bundled nginx'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all-in-one")
    parser.add_argument("--api")
    parser.add_argument("--ui")
    args = parser.parse_args()
    if bool(args.api) != bool(args.ui) or not (args.all_in_one or args.api):
        parser.error("Specify --all-in-one or both --api and --ui")
    if args.all_in_one:
        smoke(args.all_in_one)
    if args.api:
        smoke(args.api, args.ui)
