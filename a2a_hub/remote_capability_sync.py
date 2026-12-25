"""Deterministic reconciliation for versioned remote Agent capability snapshots."""
from hashlib import sha256
import json


def reconcile_capability_snapshot(*, current_revision, incoming_revision, capabilities, observed_at, expires_at, now, current_digest=None):
    if any(isinstance(x, bool) or not isinstance(x, int) or x < 0 for x in (current_revision, incoming_revision, observed_at, expires_at, now)):
        return {"accepted": False, "reason": "revision_or_time_invalid"}
    if not isinstance(capabilities, list) or not capabilities:
        return {"accepted": False, "reason": "capabilities_invalid"}
    normalized = []
    for item in capabilities:
        if not isinstance(item, dict):
            return {"accepted": False, "reason": "capability_invalid"}
        name, version = item.get("name"), item.get("version")
        if not isinstance(name, str) or not name.strip() or not isinstance(version, str) or not version.strip():
            return {"accepted": False, "reason": "capability_invalid"}
        normalized.append({"name": name.strip(), "version": version.strip()})
    names = [x["name"] for x in normalized]
    if len(names) != len(set(names)):
        return {"accepted": False, "reason": "capability_duplicate"}
    if expires_at <= observed_at or expires_at <= now:
        return {"accepted": False, "reason": "snapshot_expired"}
    if incoming_revision < current_revision:
        return {"accepted": False, "reason": "stale_revision"}
    canonical = json.dumps(sorted(normalized, key=lambda x: x["name"]), sort_keys=True, separators=(",", ":"))
    digest = sha256(canonical.encode()).hexdigest()
    if incoming_revision == current_revision:
        if current_digest == digest:
            return {"accepted": True, "reason": "idempotent_replay", "revision": current_revision, "digest": digest}
        return {"accepted": False, "reason": "revision_conflict"}
    if incoming_revision != current_revision + 1:
        return {"accepted": False, "reason": "revision_gap"}
    return {"accepted": True, "reason": "snapshot_applied", "revision": incoming_revision, "digest": digest, "capabilities": sorted(normalized, key=lambda x: x["name"])}
