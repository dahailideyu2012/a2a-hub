-- Fencing tokens prevent a worker holding an expired lease from overwriting
-- the state written by a newer dispatcher. Existing leases are reclaimed after
-- their lease_until expires and receive a fresh token on the next claim.
ALTER TABLE delivery_outbox ADD COLUMN lease_token TEXT;
ALTER TABLE task_outbox ADD COLUMN lease_token TEXT;
