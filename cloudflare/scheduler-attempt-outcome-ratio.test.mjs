import test from "node:test";
import assert from "node:assert/strict";
import { getSchedulerAttemptOutcomeRatio } from "./scheduler-attempt-outcome-ratio.js";
function mock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}
test("reports outcome mix and settled success rate", async () => {
  const db = mock([{ lane: "agent_interconnect", total_attempts: 5, completed_attempts: 2, retry_scheduled_attempts: 1, terminal_failures: 1, lease_expiries: 1, settled_success_rate_percent: 50, latest_finished_at: 999 }]);
  const result = await getSchedulerAttemptOutcomeRatio(db, { now: 3000000 });
  assert.equal(result.totalAttempts, 5);
  assert.equal(result.items[0].settledSuccessRatePercent, 50);
  assert.equal(result.items[0].retryScheduledAttempts, 1);
  assert.deepEqual(db.calls[0].args, [408000, 3000000, null, null, 5]);
  assert.match(db.calls[0].sql, /NULLIF/);
  assert.doesNotMatch(db.calls[0].sql, /task_id|task_key|error_code/i);
});
test("lane filter is allowlisted and bound", async () => {
  const db = mock();
  await getSchedulerAttemptOutcomeRatio(db, { now: 3000000, lane: "quality_infrastructure", limit: 2 });
  assert.deepEqual(db.calls[0].args, [408000, 3000000, "quality_infrastructure", "quality_infrastructure", 2]);
});
test("invalid clock, lane and limit reject before DB", async () => {
  const db = mock();
  for (const options of [{ now: -1 }, { now: 2.5 }, { now: 1, lane: "bad" }, { now: 1, limit: 6 }]) {
    await assert.rejects(() => getSchedulerAttemptOutcomeRatio(db, options));
  }
  assert.equal(db.calls.length, 0);
});
