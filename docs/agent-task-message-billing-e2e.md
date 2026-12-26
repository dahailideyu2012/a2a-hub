# Agent → Task → Message → Billing end-to-end bridge

Task submission already creates a durable task outbox row and a task.submitted usage event. This bridge adds the missing execution-to-result path: immediately after acquiring the task lease, the worker reserves one agent.execution usage event under the exact tenant/task/token/expiry fence. If quota cannot be reserved, it fails the task before calling the remote Agent.

After the remote Agent returns, a single D1 batch completes the task, creates a compact task-result message addressed to the initiator, and creates the existing delivery outbox row. The message carries a result digest and task GET URL rather than duplicating a potentially large result payload. The existing delivery queue then records attempts and transitions the message to delivered/failed. The result message is billed through the agent.execution event, avoiding a second message.accepted charge for an internal task result.

The SQLite end-to-end test applies production migrations with foreign keys enabled and executes the exact production SQL extracted from the usage reservation and result bridge modules. It verifies billing, task completion, message creation, outbox creation and delivery status as one tenant-scoped chain. No production queue, Agent endpoint, secrets or deployment is used.
