"""Fail-closed destination validation for outbound Agent HTTP requests."""
import ipaddress
from urllib.parse import urlsplit


def validate_outbound_target(url, *, resolved_addresses, allowed_hosts):
    if not isinstance(url, str) or not isinstance(resolved_addresses, (list, tuple, set)):
        return {"allowed": False, "reason": "input_invalid"}
    if not isinstance(allowed_hosts, (list, tuple, set, frozenset)) or not allowed_hosts:
        return {"allowed": False, "reason": "allowlist_invalid"}
    if any(not isinstance(item, str) or not item.strip() for item in allowed_hosts):
        return {"allowed": False, "reason": "allowlist_invalid"}
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").rstrip(".").lower()
        port = parsed.port
    except ValueError:
        return {"allowed": False, "reason": "url_invalid"}
    if parsed.scheme not in {"https", "http"} or not host or parsed.username is not None or parsed.password is not None:
        return {"allowed": False, "reason": "url_not_permitted"}
    if port not in (None, 80, 443):
        return {"allowed": False, "reason": "port_not_permitted"}
    allow = {x.rstrip(".").lower() for x in allowed_hosts}
    if host not in allow:
        return {"allowed": False, "reason": "host_not_allowlisted"}
    try:
        host_ip = ipaddress.ip_address(host)
    except ValueError:
        host_ip = None
    if host_ip is not None and not host_ip.is_global:
        return {"allowed": False, "reason": "host_ip_not_public"}
    if not resolved_addresses:
        return {"allowed": False, "reason": "dns_resolution_missing"}
    for address in resolved_addresses:
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            return {"allowed": False, "reason": "resolved_ip_invalid"}
        if not ip.is_global:
            return {"allowed": False, "reason": "resolved_ip_not_public"}
    return {"allowed": True, "reason": "destination_validated", "host": host}
