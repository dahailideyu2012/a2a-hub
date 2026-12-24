const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function canonical(snapshot, label) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) ||
      !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
      !Array.isArray(snapshot.capabilities) || snapshot.capabilities.length > 500) {
    throw new TypeError(label + " snapshot is invalid");
  }
  const seen = new Set();
  const capabilities = snapshot.capabilities.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        typeof item.id !== "string" || !ID.test(item.id)) throw new TypeError(label + " capability is invalid");
    if (seen.has(item.id)) throw new TypeError(label + " contains duplicate capability IDs");
    seen.add(item.id);
    if (JSON.stringify(item).length > 8192) throw new RangeError(label + " capability exceeds 8 KiB");
    return JSON.parse(JSON.stringify(item));
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { revision: snapshot.revision, capabilities };
}
export function reconcileCapabilitySnapshot(localInput, remoteInput) {
  const local = canonical(localInput, "local");
  const remote = canonical(remoteInput, "remote");
  const same = JSON.stringify(local) === JSON.stringify(remote);
  if (remote.revision < local.revision) {
    return { applied: false, reason: "stale_remote_revision", snapshot: local, removed: [] };
  }
  if (remote.revision === local.revision) {
    return same
      ? { applied: false, reason: "already_current", snapshot: local, removed: [] }
      : { applied: false, reason: "revision_content_conflict", snapshot: local, removed: [] };
  }
  const remoteIds = new Set(remote.capabilities.map(x => x.id));
  const removed = local.capabilities.map(x => x.id).filter(id => !remoteIds.has(id)).sort();
  return { applied: true, reason: null, snapshot: remote, removed };
}
