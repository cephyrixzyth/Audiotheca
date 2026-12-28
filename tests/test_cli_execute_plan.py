import json

from api import decisions
from audiotheca import cli, transaction_ledger


def test_cli_candidate_preserves_saved_plan_until_explicit_valid_import(tmp_path, monkeypatch):
    stamp = "20261227_1600"
    lib = tmp_path / "library"
    lib.mkdir()
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(lib))
    monkeypatch.setattr(decisions, "DECISIONS_DIR", tmp_path / "decisions")
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    saved = decisions.save_plan(decisions.ApprovedPlan(stamp, "original", [
        decisions.DuplicateDecision("old", "keeper", ["discard"])]))
    before = saved.read_bytes()
    keeper, discard = lib / "a.wav", lib / "b.wav"
    for file in keeper, discard:
        file.write_bytes(b"audio")
    candidate = tmp_path / "plan.json"
    decision = decisions.DuplicateDecision("new", str(keeper), [str(discard)],
        identities=decisions.approval_identities([str(keeper), str(discard)]))
    valid = decisions.ApprovedPlan(stamp, "candidate", [decision]).to_dict()

    def run(*options):
        args = cli.build_parser().parse_args(["execute", "--stamp", stamp, "--root", str(lib),
                                              *options, str(candidate)])
        return args.handler(args)

    for data in ({**valid, "stamp": "20261226_1600"}, {**valid, "duplicate_decisions": []},
                 {**valid, "duplicate_decisions": [None]}, {"bad": True}, valid):
        candidate.write_text(json.dumps(data))
        assert run("--dry-run", "--plan") == (0 if data == valid else 1)
        assert saved.read_bytes() == before
    discard.write_bytes(b"changed")
    assert run("--dry-run", "--plan") == 1
    assert run("--import-plan") == 1
    assert saved.read_bytes() == before
    discard.write_bytes(b"audio")
    assert run("--dry-run", "--import-plan") == 1
    assert saved.read_bytes() == before
    assert run("--import-plan") == 0
    assert json.loads(saved.read_text()) == valid
    assert discard.exists() and keeper.exists()
