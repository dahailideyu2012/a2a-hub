# CI acceptance evidence

Each completed PR workflow run is archived against immutable head_sha, workflow name, run ID, status and conclusion. The classifier returns PASS only for a completed successful run with a valid exact 40-character SHA and matching expected SHA. Queued, in-progress, cancelled, failed, mismatched and unknown outcomes remain BLOCKED.

This is per-workflow evidence, not a complete PR acceptance verdict. Python 8/8, Cloudflare JS, Safety Guard, archive/tree/byte parity, source review, local tests and WorkBuddy's independent read-only verdict must still be aggregated. The workflow never reruns CI, merges or deploys.
