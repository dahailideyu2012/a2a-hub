import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalizeEvidenceArchive, verifyEvidenceArtifactBytes } from "./evidence-archive-integrity.js";
const digest = "a".repeat(64);
test("canonicalizes archive paths and hashes in deterministic order", () => {
  const result = canonicalizeEvidenceArchive([
    { path: "z/file.txt", size: 2, sha256: digest.toUpperCase() },
    { path: "a/file.txt", size: 1, sha256: digest }
  ]);
  assert.deepEqual(result.entries.map(x => x.path), ["a/file.txt", "z/file.txt"]);
  assert.equal(result.totalBytes, 3);
  assert.equal(result.entries[1].sha256, digest);
});
test("rejects traversal, absolute, duplicate and malformed archive entries", () => {
  for (const path of ["../secret", "/absolute", "a/../b", "C:/secret", "a\\b"]) {
    assert.throws(() => canonicalizeEvidenceArchive([{ path, size: 1, sha256: digest }]));
  }
  assert.throws(() => canonicalizeEvidenceArchive([
    { path: "same", size: 1, sha256: digest }, { path: "same", size: 1, sha256: digest }
  ]), /duplicate/);
  assert.throws(() => canonicalizeEvidenceArchive([{ path: "x", size: -1, sha256: digest }]), /invalid/);
});
test("enforces file-count and aggregate-byte limits", () => {
  assert.throws(() => canonicalizeEvidenceArchive([{ path: "a", size: 2, sha256: digest }], { maxTotalBytes: 1 }), /byte limit/);
  assert.throws(() => canonicalizeEvidenceArchive([{ path: "a", size: 1, sha256: digest }], { maxFiles: 0 }), /bounds/);
});
test("verifies exact artifact bytes with SHA-256", async () => {
  const bytes = new TextEncoder().encode("evidence");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const result = await verifyEvidenceArtifactBytes(bytes, sha);
  assert.equal(result.valid, true);
  assert.equal(result.size, 8);
});
test("reports digest mismatch and rejects oversized or malformed inputs", async () => {
  const bytes = new TextEncoder().encode("evidence");
  assert.equal((await verifyEvidenceArtifactBytes(bytes, "0".repeat(64))).valid, false);
  await assert.rejects(() => verifyEvidenceArtifactBytes(bytes, digest, { maxBytes: 2 }), /invalid/);
  await assert.rejects(() => verifyEvidenceArtifactBytes(bytes, "bad"), /SHA-256/);
});
