"""Tenant-bound versioned remote capability snapshot reconciliation."""
import hashlib
import json
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


def build_capability_snapshot(*, tenant_id, agent_id, revision, observed_at, expires_at, capabilities):
    if not isinstance(tenant_id, str) or not _ID.fullmatch(tenant_id):
        raise ValueError("tenant_id is invalid")
    if not isinstance(agent_id, str) or not _ID.fullmatch(agent_id):
        raise ValueError("agent_id is invalid")
    for name, value, minimum in (("revision", revision, 1), ("observed_at", observed_at, 0), ("expires_at", expires_at, 1)):
        if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
            raise ValueError(f"{name} is invalid")
    if expires_at <= observed_at:
        raise ValueError("snapshot expiry must follow observation")
    if not isinstance(capabilities, list) or len(capabilities) > 500:
        raise ValueError("capabilities are invalid")
    for item in capabilities:
        if not isinstance(item, str) or not item or len(item) > 128 or item.strip() != item or any(ord(c) < 32 for c in item):
            raise ValueError("capability entry is invalid")
    if len(set(capabilities)) != len(capabilities):
        raise ValueError("capabilities contain duplicates")
    value = {"tenant_id": tenant_id, "agent_id": agent_id, "revision": revision,
             "observed_at": observed_at, "expires_at": expires_at, "capabilities": sorted(capabilities)}
    value["digest"] = hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return value


def reconcile_capability_snapshot(*, current, incoming, now, max_ttl_seconds=86400, max_clock_skew_seconds=30):
    def deny(reason):
        return {"accepted": False, "idempotent": False, "reason": reason}
    if isinstance(now, bool) or not isinstance(now, int) or now < 0:
        raise ValueError("now is invalid")
    if not isinstance(incoming, dict):
        return deny("snapshot_invalid")
    try:
        rebuilt = build_capability_snapshot(**{k: incoming[k] for k in ("tenant_id", "agent_id", "revision", "observed_at", "expires_at", "capabilities")})
    except (KeyError, TypeError, ValueError):
        return deny("snapshot_invalid")
    if set(incoming) != set(rebuilt) or incoming.get("digest") != rebuilt["digest"]:
        return deny("snapshot_digest_mismatch")
    if incoming["observed_at"] > now + max_clock_skew_seconds:
        return deny("snapshot_from_future")
    if incoming["expires_at"] <= now:
        return deny("snapshot_expired")
    if incoming["expires_at"] - incoming["observed_at"] > max_ttl_seconds:
        return deny("snapshot_ttl_exceeds_policy")
    if current is None:
        if incoming["revision"] != 1:
            return deny("initial_revision_must_be_one")
        return {"accepted": True, "idempotent": False, "reason": "snapshot_created", "snapshot": rebuilt}
    if not isinstance(current, dict) or current.get("tenant_id") != incoming["tenant_id"] or current.get("agent_id") != incoming["agent_id"]:
        return deny("snapshot_identity_mismatch")
    revision = current.get("revision")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
        return deny("current_snapshot_invalid")
    if incoming["revision"] < revision:
        return deny("stale_revision")
    if incoming["revision"] == revision:
        if incoming["digest"] == current.get("digest"):
            return {"accepted": True, "idempotent": True, "reason": "exact_snapshot_replay", "snapshot": dict(current)}
        return deny("revision_conflict")
    if incoming["revision"] != revision + 1:
        return deny("revision_gap")
    if incoming["observed_at"] < current.get("observed_at", 0):
        return deny("observation_time_regressed")
    return {"accepted": True, "idempotent": False, "reason": "snapshot_advanced", "snapshot": rebuilt}
