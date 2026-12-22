import test from "node:test";
import assert from "node:assert/strict";
import { getSchedulerAttemptDurationProfile } from "./scheduler-attempt-duration-profile.js";
function mock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}
test("returns bounded seven-day duration aggregates", async () => {
  const db = mock([{ lane: "agent_interconnect", outcome: "completed", duration_band: "1m_to_5m", attempt_count: 2, average_duration_seconds: 120, max_duration_seconds: 180 }]);
  const result = await getSchedulerAttemptDurationProfile(db, { now: 1000000 });
  assert.equal(result.totalAttempts, 2);
  assert.equal(result.items[0].durationBand, "1m_to_5m");
  assert.deepEqual(db.calls[0].args, [395200, 1000000, null, null, null, null, 25]);
  assert.match(db.calls[0].sql, /finished_at>=\?/);
  assert.doesNotMatch(db.calls[0].sql, /task_id|task_key|error_code/i);
});
test("allowlisted lane and outcome filters are bound", async () => {
  const db = mock();
  await getSchedulerAttemptDurationProfile(db, { now: 1000000, lane: "billing_operations", outcome: "retry_scheduled", limit: 5 });
  assert.deepEqual(db.calls[0].args, [395200, 1000000, "billing_operations", "billing_operations", "retry_scheduled", "retry_scheduled", 5]);
});
test("invalid clock, lane, outcome and limit reject before DB", async () => {
  const db = mock();
  for (const options of [{ now: -1 }, { now: 1.5 }, { now: 1, lane: "bad" }, { now: 1, outcome: "unknown" }, { now: 1, limit: 26 }]) {
    await assert.rejects(() => getSchedulerAttemptDurationProfile(db, options));
  }
  assert.equal(db.calls.length, 0);
});
