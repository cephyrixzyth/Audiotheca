"""Rendered Compose modes keep one API per appdata folder and one owner per host port."""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def _compose_available() -> bool:
    if not shutil.which("docker"):
        return False
    return subprocess.run(["docker", "compose", "version"], capture_output=True).returncode == 0


@pytest.mark.skipif(not _compose_available(), reason="docker compose is not installed")
def test_direct_vpn_and_single_modes_render_safely():
    result = subprocess.run([sys.executable, str(ROOT / "deploy/unraid/check_compose_modes.py")],
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.count("[OK]") == 3


def test_vpn_mode_is_an_override_not_a_second_api():
    from audiotheca import dkr_tun
    vpn = (ROOT / "deploy/unraid/docker-compose.vpn.yml").read_text(encoding="utf-8")
    base = (ROOT / "deploy/unraid/docker-compose.yml").read_text(encoding="utf-8")
    assert "gluetun:" in vpn and "gluetun:" not in base
    assert "api-vpn" not in vpn + base and "searxng-vpn" not in vpn + base
    assert dkr_tun.parse_compose_services()["has_gluetun"] is True
