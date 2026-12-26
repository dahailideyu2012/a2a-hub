# Agent sync checkpoint persistence

The checkpoint stores a remote cursor, ETag, remote revision, due time and fenced lease under the composite tenant/Agent key. A worker claims only a due, unleased or expired checkpoint. Completion requires the current lease token and cannot move the remote revision backwards. Failure clears the lease, increments a durable failure counter and persists bounded exponential backoff. Remote authentication, endpoint egress validation and payload signature verification remain in the existing discovery/transport layer.
