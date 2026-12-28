"""Exercise real OSC on fresh loopback sockets, without reading the user's OSC target."""

from __future__ import annotations

import argparse
import multiprocessing
import socket
import sys
from pathlib import Path


def check_start(index: int) -> int:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from audiotheca import osc_out

    ipv6 = index % 2 and socket.has_ipv6
    family, host = (socket.AF_INET6, "::1") if ipv6 else (socket.AF_INET, "127.0.0.1")
    total = 0
    for target in range(2):
        with socket.socket(family, socket.SOCK_DGRAM) as listener:
            listener.bind((host, 0))
            listener.settimeout(1)
            config = {"enabled": True, "host": host, "port": listener.getsockname()[1]}
            for size in (2, osc_out.MAX_MESSAGES, 5):
                batch = [{"address": "/prism/beat", "args": [total + i]} for i in range(size)]
                osc_out.send(batch, config=config, local_only=True)
                for message in batch:
                    try:
                        packet = listener.recv(512)
                    except TimeoutError as exc:
                        raise RuntimeError(f"Start {index}, {host}, target {target}: missing packet {total}") from exc
                    if packet != osc_out.encode(message["address"], message["args"]):
                        raise RuntimeError(f"Start {index}, {host}, target {target}: unexpected packet at {total}")
                    total += 1
    result = osc_out.loopback_test()
    if result["received"] != result["sent"]:
        raise RuntimeError(f"Start {index}: incomplete self-test {result}")
    return total + result["received"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--starts", type=int, default=8)
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    if min(args.starts, args.workers) < 1:
        parser.error("starts and workers must be positive")
    # Reusing a process masks cold-start loss. Keep each run independent.
    with multiprocessing.get_context("spawn").Pool(min(args.starts, args.workers), maxtasksperchild=1) as pool:
        counts = pool.map(check_start, range(args.starts), chunksize=1)
    print(f"{len(counts)} fresh processes, {sum(counts)} OSC packets received")


if __name__ == "__main__":
    main()
