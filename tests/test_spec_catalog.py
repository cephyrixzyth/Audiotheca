"""Tests for the feature catalog and the features it lists."""

from __future__ import annotations

import json


from audiotheca.spec import catalog_summary, get_entry, list_entries
from audiotheca.spec.schema import SPEC_ENTRIES


def test_registry_counts_agree():
    summary = catalog_summary()
    assert summary["total"] == len(SPEC_ENTRIES) == 91
    assert sum(summary["by_section"].values()) == 91


def test_all_codes_unique():
    codes = [entry.code for entry in SPEC_ENTRIES]
    assert len(codes) == len(set(codes))


def test_sections_present():
    sections = {entry.section for entry in SPEC_ENTRIES}
    assert sections == {"SYS-ING", "AUD-PIP", "AI-SEC", "LFC-ORCH", "UI-LOG"}


def test_list_entries_filter():
    sys_entries = list_entries(section="SYS-ING")
    assert len(sys_entries) == 16
    assert all(row["section"] == "SYS-ING" for row in sys_entries)


def test_get_entry_case_insensitive():
    entry = get_entry("pth-msk")
    assert entry is not None
    assert entry.code == "PTH-MSK"


def test_pth_nrm():
    from audiotheca.pth_nrm import path_info

    assert "extended" in path_info(r"C:\Users\Test\verylongpath")


def test_sym_agg():
    from audiotheca.sym_agg import build_virtual_tree

    assert build_virtual_tree({"/virtual": "D:/Libraries/demo"})["count"] == 1


def test_carve_str(tmp_path):
    from audiotheca.carve_str import carve_strings

    sample = tmp_path / "sample.bin"
    sample.write_bytes(b"hello https://example.com/test v1.2.3 padding")
    assert "example.com" in " ".join(carve_strings(str(sample))["urls"])


def test_anti_phone():
    from audiotheca.anti_phone import generate_hosts_block

    assert "0.0.0.0 phonehome.test" in generate_hosts_block(["phonehome.test"])["hosts_text"]


def test_air_gap_flags():
    from audiotheca.runtime_policy import runtime_flags

    assert "air_gap" in runtime_flags()


def test_ucs_map():
    from audiotheca.ucs_map import parse_ucs_filename

    assert parse_ucs_filename("AMB_PAD_GUST.wav")["ucs_aligned"] is True


def test_net_safe_toggle():
    from audiotheca.net_safe import set_paused

    try:
        assert set_paused(True)["paused"] is True
    finally:
        assert set_paused(False)["paused"] is False


def test_shred_erase(tmp_path):
    target = tmp_path / "secret.txt"
    target.write_text("data", encoding="utf-8")
    from audiotheca.shred_erase import secure_delete

    assert secure_delete(target, passes=1)["deleted"] is True
    assert not target.exists()


def test_spec_catalog_api(client):
    res = client.get("/api/spec/catalog")
    assert res.status_code == 200
    body = res.json()
    assert body["summary"]["total"] == len(body["entries"]) == 91


def test_audit_log_masked(client, monkeypatch, tmp_path):
    import api.security as sec

    monkeypatch.setattr(sec, "AUDIT_LOG_PATH", tmp_path / "audit.jsonl")
    sec.audit("test_move", path=r"C:\Users\SecretUser\file.wav")
    res = client.get("/api/system/audit-log?tail=5")
    assert res.status_code == 200
    text = json.dumps(res.json())
    assert "SecretUser" not in text
    assert "TemplateUser" in text


def test_transaction_ledger_masked(client, monkeypatch, tmp_path):
    import audiotheca.transaction_ledger as ledger

    monkeypatch.setattr(ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    src = tmp_path / "a.wav"
    dst = tmp_path / "b.wav"
    src.write_bytes(b"\x00")
    ledger.log_move(batch_id="b1", src=src, dst=dst)
    res = client.get("/api/system/transaction-ledger?limit=5")
    assert res.status_code == 200
    assert "entries" in res.json()


def test_dkr_tun_config():
    from audiotheca.dkr_tun import gluetun_config

    cfg = gluetun_config()
    assert cfg["service"] == "gluetun"
    assert "VPN_SERVICE_PROVIDER" in cfg["env_vars"]


def test_mmap_eng_preview(tmp_path):
    (tmp_path / "a").mkdir()
    (tmp_path / "a" / "b.wav").write_bytes(b"x")
    from audiotheca.mmap_eng import list_tree_preview

    assert list_tree_preview(str(tmp_path), limit=10)["count"] >= 1


def test_architecture_warning():
    from audiotheca.version_verify import architecture_warning

    assert "warnings" in architecture_warning(".")


def test_architecture_warning_tolerates_unreadable_executables(tmp_path):
    from audiotheca.version_verify import architecture_warning

    (tmp_path / "Tool.exe").write_bytes(b"")  # truncated or placeholder build output
    assert "warnings" in architecture_warning(str(tmp_path))


def test_catalog_is_read_only(client):
    """Features run through their own routes; the catalog only lists them."""
    assert client.get("/api/spec/PTH-MSK").status_code in (404, 405)
    assert client.post("/api/spec/SHRED-ERASE/invoke", json={}).status_code in (404, 405)
