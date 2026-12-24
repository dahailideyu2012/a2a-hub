function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid");
}

export function transitionCircuitBreaker(state, event, config = {}) {
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new TypeError("state is invalid");
  if (!event || typeof event !== "object" || Array.isArray(event)) throw new TypeError("event is invalid");
  const threshold = config.failureThreshold ?? 5;
  const cooldownSeconds = config.cooldownSeconds ?? 60;
  integer(threshold, "failureThreshold", 1, 100);
  integer(cooldownSeconds, "cooldownSeconds", 1, 86400);
  const { now, type, probeId = null } = event;
  integer(now, "now");
  if (!["success", "failure", "tick"].includes(type)) throw new TypeError("event type is invalid");

  const mode = state.mode ?? "closed";
  const failures = state.failures ?? 0;
  const openedAt = state.openedAt ?? null;
  const activeProbe = state.activeProbe ?? null;
  const epoch = state.epoch ?? 0;
  if (!["closed", "open", "half_open"].includes(mode)) throw new TypeError("breaker mode is invalid");
  integer(failures, "failures", 0, 1000000);
  integer(epoch, "epoch", 0);
  if (openedAt !== null) integer(openedAt, "openedAt");
  if (activeProbe !== null && typeof activeProbe !== "string") throw new TypeError("activeProbe is invalid");

  if (mode === "open") {
    if (openedAt === null) throw new TypeError("open breaker requires openedAt");
    if (now - openedAt < cooldownSeconds) {
      return { action: "reject", state: { mode, failures, openedAt, activeProbe: null, epoch } };
    }
    if (type !== "tick" || typeof probeId !== "string" || !probeId) {
      return { action: "probe_required", state: { mode, failures, openedAt, activeProbe: null, epoch } };
    }
    return {
      action: "allow_probe",
      state: { mode: "half_open", failures, openedAt, activeProbe: probeId, epoch: epoch + 1 }
    };
  }

  if (mode === "half_open") {
    if (typeof probeId !== "string" || probeId !== activeProbe) {
      return { action: "ignore", reason: "stale_probe", state: { mode, failures, openedAt, activeProbe, epoch } };
    }
    if (type === "success") {
      return { action: "close", state: { mode: "closed", failures: 0, openedAt: null, activeProbe: null, epoch } };
    }
    if (type === "failure") {
      return { action: "reopen", state: { mode: "open", failures: threshold, openedAt: now, activeProbe: null, epoch } };
    }
    return { action: "wait", state: { mode, failures, openedAt, activeProbe, epoch } };
  }

  if (type === "success") {
    return { action: "allow", state: { mode: "closed", failures: 0, openedAt: null, activeProbe: null, epoch } };
  }
  if (type === "failure") {
    const nextFailures = failures + 1;
    if (nextFailures >= threshold) {
      return { action: "open", state: { mode: "open", failures: nextFailures, openedAt: now, activeProbe: null, epoch: epoch + 1 } };
    }
    return { action: "allow", state: { mode: "closed", failures: nextFailures, openedAt: null, activeProbe: null, epoch } };
  }
  return { action: "allow", state: { mode: "closed", failures, openedAt: null, activeProbe: null, epoch } };
}
