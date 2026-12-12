"""Captura el fingerprint determinista de baseline antes de editar el motor."""
from datetime import datetime, timezone
import json
import pathlib
import sys
import tempfile

BOT_DIR = pathlib.Path(__file__).resolve().parents[1]
TESTS_DIR = BOT_DIR / "tests"
for p in (str(BOT_DIR), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from _replay_harness import fingerprint, run_synthetic_replay  # noqa: E402


def main() -> None:
    with tempfile.TemporaryDirectory() as d1, tempfile.TemporaryDirectory() as d2:
        res_a = run_synthetic_replay(pathlib.Path(d1))
        res_b = run_synthetic_replay(pathlib.Path(d2))

    excluded = []
    fp0_a = fingerprint(res_a["run0"])
    fp0_b = fingerprint(res_b["run0"])
    fp1_a = fingerprint(res_a["run1"])
    fp1_b = fingerprint(res_b["run1"])

    if fp0_a != fp0_b or fp1_a != fp1_b:
        excluded = ["bot_d"]
        fp0_a = fingerprint(res_a["run0"], exclude_bots=excluded)
        fp0_b = fingerprint(res_b["run0"], exclude_bots=excluded)
        fp1_a = fingerprint(res_a["run1"], exclude_bots=excluded)
        fp1_b = fingerprint(res_b["run1"], exclude_bots=excluded)
        if fp0_a != fp0_b or fp1_a != fp1_b:
            raise RuntimeError(
                f"Replay sintético no determinista incluso excluyendo bot_d: "
                f"run0=({fp0_a}, {fp0_b}), run1=({fp1_a}, {fp1_b})"
            )

    fixture_path = TESTS_DIR / "fixtures" / "replay_fingerprint_baseline.json"
    fixture_path.parent.mkdir(parents=True, exist_ok=True)
    out = {
        "run0": fp0_a,
        "run1": fp1_a,
        "excluded": excluded,
        "captured_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    fixture_path.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
