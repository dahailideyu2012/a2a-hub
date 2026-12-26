"""Pure classifier for comparing metered and billed usage totals."""
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_MAX = 2**53 - 1


def classify_billing_reconciliation(*, tenant_id, period_id, expected_units, billed_units, tolerance_units=0):
    """Classify aggregate usage totals; this function does not create or settle invoices."""
    if (not isinstance(tenant_id, str) or not _ID.fullmatch(tenant_id)
            or not isinstance(period_id, str) or not _ID.fullmatch(period_id)
            or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > _MAX
                   for v in (expected_units, billed_units, tolerance_units))):
        return {"status": "invalid", "reason": "input_invalid"}
    delta = billed_units - expected_units
    if delta == 0:
        status = "matched"
    elif abs(delta) <= tolerance_units:
        status = "within_tolerance"
    elif delta > 0:
        status = "overbilled"
    else:
        status = "underbilled"
    return {"status": status, "reason": status, "delta_units": delta}
