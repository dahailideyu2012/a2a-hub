from a2a_hub.outbound_request_guard import validate_outbound_target


def call(**overrides):
    args = dict(url="https://agent.example/api", resolved_addresses=["93.184.216.34"], allowed_hosts=["agent.example"])
    args.update(overrides)
    return validate_outbound_target(**args)


def test_allows_allowlisted_public_destination():
    assert call()["allowed"] is True


def test_rejects_private_loopback_and_mixed_dns_answers():
    assert call(resolved_addresses=["127.0.0.1"])["reason"] == "resolved_ip_not_public"
    assert call(resolved_addresses=["93.184.216.34", "10.0.0.2"])["reason"] == "resolved_ip_not_public"


def test_rejects_credentials_unapproved_hosts_ports_and_missing_dns():
    assert call(url="https://user:pass@agent.example")["reason"] == "url_not_permitted"
    assert call(url="https://evil.example")["reason"] == "host_not_allowlisted"
    assert call(url="https://agent.example:8443")["reason"] == "port_not_permitted"
    assert call(resolved_addresses=[])["reason"] == "dns_resolution_missing"


def test_invalid_allowlist_fails_closed():
    assert call(allowed_hosts=None)["reason"] == "allowlist_invalid"
    assert call(allowed_hosts=[" "])["reason"] == "allowlist_invalid"
