"""Tenant-aware bounded admission decisions for the task execution plane."""
def evaluate_admission(*, tenant_id, global_in_flight, tenant_in_flight, global_limit,
                       tenant_limit, queued_tasks, queue_limit, oldest_queue_age_seconds,
                       max_queue_age_seconds, requested_slots=1):
    if not isinstance(tenant_id, str) or not tenant_id or len(tenant_id) > 128:
        raise ValueError("tenant_id is invalid")
    values = locals().copy()
    values.pop("tenant_id")
    for name, value in values.items():
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise ValueError(f"{name} is invalid")
    if min(global_limit, tenant_limit, queue_limit, requested_slots) < 1:
        raise ValueError("limits and requested_slots must be positive")
    if tenant_limit > global_limit:
        raise ValueError("tenant_limit cannot exceed global_limit")

    def deny(reason, retry_after=1):
        return {"accepted": False, "reason": reason, "retry_after_seconds": retry_after,
                "global_remaining": max(0, global_limit - global_in_flight),
                "tenant_remaining": max(0, tenant_limit - tenant_in_flight)}

    if oldest_queue_age_seconds > max_queue_age_seconds:
        return deny("queue_age_slo_exceeded", min(60, max(1, oldest_queue_age_seconds - max_queue_age_seconds)))
    if queued_tasks >= queue_limit:
        return deny("queue_capacity_exhausted", 5)
    if global_in_flight + requested_slots > global_limit:
        return deny("global_capacity_exhausted", 2)
    if tenant_in_flight + requested_slots > tenant_limit:
        return deny("tenant_capacity_exhausted", 2)
    return {"accepted": True, "reason": "capacity_available", "retry_after_seconds": 0,
            "global_remaining": global_limit - global_in_flight - requested_slots,
            "tenant_remaining": tenant_limit - tenant_in_flight - requested_slots}
