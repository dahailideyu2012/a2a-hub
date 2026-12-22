"""Exact-head local acceptance gate for A2A Hub.

Runs the Python and Cloudflare JavaScript suites, then verifies a fresh Git
archive against the exact tracked tree and bytes. WorkBuddy acceptance and
GitHub CI remain independent required gates; this script never merges/deploys.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def run(command: list[str], timeout: int = 1800) -> dict:
    started = time.monotonic()
    result = subprocess.run(
        command, cwd=ROOT, text=True, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, timeout=timeout, check=False,
    )
    return {
        "command": command,
        "exit_code": result.returncode,
        "duration_seconds": round(time.monotonic() - started, 3),
        "output_tail": result.stdout[-6000:],
    }


def git(*args: str) -> str:
    result = subprocess.run(
        ["git", *args], cwd=ROOT, text=True, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, check=True,
    )
    return result.stdout.strip()


def archive_integrity() -> dict:
    head = git("rev-parse", "HEAD")
    tracked = set(filter(None, git("ls-tree", "-r", "--name-only", "HEAD").splitlines()))
    with tempfile.TemporaryDirectory(prefix="a2a-hub-accept-") as temp:
        archive = Path(temp) / "head.zip"
        with archive.open("wb") as output:
            subprocess.run(
                ["git", "archive", "--format=zip", "HEAD"],
                cwd=ROOT, stdout=output, stderr=subprocess.PIPE, check=True,
            )
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        with zipfile.ZipFile(archive) as bundle:
            bad_member = bundle.testzip()
            archived = {name for name in bundle.namelist() if not name.endswith("/")}
            if bad_member:
                raise RuntimeError(f"archive CRC failed: {bad_member}")
            if archived != tracked:
                raise RuntimeError(
                    f"archive tree mismatch: missing={sorted(tracked-archived)[:20]}, "
                    f"extra={sorted(archived-tracked)[:20]}"
                )
            mismatches = []
            for path in sorted(tracked):
                source = subprocess.run(
                    ["git", "show", f"HEAD:{path}"], cwd=ROOT,
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True,
                ).stdout
                if bundle.read(path) != source:
                    mismatches.append(path)
                    if len(mismatches) >= 20:
                        break
            if mismatches:
                raise RuntimeError(f"archive byte mismatch: {mismatches}")
        return {
            "head": head,
            "archive_sha256": digest,
            "tracked_files": len(tracked),
            "zip_test": "PASS",
            "tree_parity": "PASS",
            "byte_parity": "PASS",
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected-head", default="")
    parser.add_argument("--skip-python", action="store_true")
    parser.add_argument("--skip-javascript", action="store_true")
    args = parser.parse_args()
    report = {"result": "BLOCKED", "stages": {}}
    try:
        head = git("rev-parse", "HEAD")
        report["head"] = head
        if args.expected_head and head != args.expected_head:
            raise RuntimeError(f"exact HEAD mismatch: expected {args.expected_head}, got {head}")
        if not args.skip_python:
            stage = run([sys.executable, "-m", "pytest", "-q"])
            report["stages"]["python"] = stage
            if stage["exit_code"] != 0:
                raise RuntimeError("Python test suite failed")
        if not args.skip_javascript:
            js_tests = sorted(str(path.relative_to(ROOT)) for path in (ROOT / "cloudflare").rglob("*.test.mjs"))
            if not js_tests:
                raise RuntimeError("no Cloudflare JavaScript tests found")
            stage = run(["node", "--test", *js_tests])
            report["stages"]["cloudflare_javascript"] = stage
            if stage["exit_code"] != 0:
                raise RuntimeError("Cloudflare JavaScript test suite failed")
        report["stages"]["archive_integrity"] = archive_integrity()
        report["result"] = "LOCAL_PASS"
        report["required_external_gates"] = [
            "Python GitHub CI 8/8 on this exact HEAD",
            "Cloudflare JavaScript GitHub CI 1/1 on this exact HEAD",
            "PR Safety Guard 1/1 on this exact HEAD",
            "independent WorkBuddy read-only ACCEPT on this exact HEAD",
        ]
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0
    except Exception as exc:
        report["error"] = str(exc)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
