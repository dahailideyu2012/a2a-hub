const SHA256 = /^[a-f0-9]{64}$/i;
function validPath(path) {
  if (typeof path !== "string" || path.length < 1 || path.length > 512 ||
      path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/.test(path)) return false;
  const parts = path.split("/");
  return parts.every(part => part && part !== "." && part !== "..");
}
export function canonicalizeEvidenceArchive(entries, { maxFiles = 1000, maxTotalBytes = 50 * 1024 * 1024 } = {}) {
  if (!Array.isArray(entries) || !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > 10000 ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1) throw new RangeError("archive bounds are invalid");
  if (entries.length > maxFiles) throw new RangeError("archive file count exceeded");
  const seen = new Set();
  let totalBytes = 0;
  const normalized = entries.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        !validPath(entry.path) || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
        typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256)) {
      throw new TypeError("archive entry is invalid");
    }
    if (seen.has(entry.path)) throw new TypeError("duplicate archive path");
    seen.add(entry.path);
    totalBytes += entry.size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > maxTotalBytes) throw new RangeError("archive byte limit exceeded");
    return { path: entry.path, size: entry.size, sha256: entry.sha256.toLowerCase() };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { schemaVersion: 1, fileCount: normalized.length, totalBytes, entries: normalized };
}
export async function verifyEvidenceArtifactBytes(bytes, expectedSha256, { maxBytes = 50 * 1024 * 1024 } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxBytes || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError("artifact bytes or size limit is invalid");
  }
  if (typeof expectedSha256 !== "string" || !SHA256.test(expectedSha256)) throw new TypeError("expected SHA-256 is invalid");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const actual = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
  return { valid: actual === expectedSha256.toLowerCase(), actualSha256: actual, size: bytes.byteLength };
}
