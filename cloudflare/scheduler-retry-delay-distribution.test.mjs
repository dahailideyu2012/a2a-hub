import test from "node:test";
import assert from "node:assert/strict";
import { getSchedulerRetryDelayDistribution } from "./scheduler-retry-delay-distribution.js";
function mock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}
test("reports bounded retry delay bands over thirty days", async () => {
  const db = mock([{ lane: "billing_operations", delay_band: "1m_to_5m", retry_count: 2, average_delay_seconds: 120, max_delay_seconds: 180 }]);
  const result = await getSchedulerRetryDelayDistribution(db, { now: 3000000 });
  assert.equal(result.totalRetries, 2);
  assert.equal(result.items[0].delayBand, "1m_to_5m");
  assert.deepEqual(db.calls[0].args, [408000, 3000000, null, null, 25]);
  assert.match(db.calls[0].sql, /outcome='retry_scheduled'/);
  assert.match(db.calls[0].sql, /retry_at>=finished_at/);
  assert.doesNotMatch(db.calls[0].sql, /task_id|task_key|error_code/i);
});
test("lane filter is allowlisted and bound", async () => {
  const db = mock();
  await getSchedulerRetryDelayDistribution(db, { now: 3000000, lane: "platform_operations", limit: 4 });
  assert.deepEqual(db.calls[0].args, [408000, 3000000, "platform_operations", "platform_operations", 4]);
});
test("invalid clock, lane and limit reject before DB", async () => {
  const db = mock();
  for (const options of [{ now: -1 }, { now: 1.1 }, { now: 1, lane: "bad" }, { now: 1, limit: 26 }]) {
    await assert.rejects(() => getSchedulerRetryDelayDistribution(db, options));
  }
  assert.equal(db.calls.length, 0);
});
