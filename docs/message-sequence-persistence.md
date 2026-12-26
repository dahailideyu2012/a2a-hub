# Message conversation sequence persistence

Conversation counters and per-message allocation records persist ordering across retries and process restarts. Allocation is a D1 batch: initialize the tenant/conversation counter, insert a unique allocation using the next sequence, advance the counter only when that insert changed one row, and project the sequence onto the message. The unique allocation key makes replay idempotent; the unique tenant/conversation/sequence index prevents duplicate ordering values. Ordering is scoped by tenant and conversation, not globally.
