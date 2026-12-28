"""Network helpers for IP allowlist (e.g. kiosk office network restriction)."""
import ipaddress
from typing import List, Optional
from fastapi import Request


def get_client_ip(request: Request) -> Optional[str]:
    """Use ASGI peer unless a controlled ingress appends a known number of hops."""
    from app.core.config import settings
    hops = settings.TRUSTED_PROXY_HOPS
    if hops:
        chain = request.headers.get("x-forwarded-for", "").split(",")
        if len(chain) >= hops:
            try:
                return str(ipaddress.ip_address(chain[-hops].strip()))
            except ValueError:
                pass
        return None
    return request.client.host if request.client else None


def is_ip_in_allowed_list(client_ip: Optional[str], allowed: List[str]) -> bool:
    """
    Return True if client_ip is in the allowed list.
    allowed can contain single IPs (e.g. "192.168.1.10") or CIDR networks (e.g. "192.168.1.0/24").
    """
    if not client_ip or not allowed:
        return False
    try:
        ip = ipaddress.ip_address(client_ip)
    except ValueError:
        return False
    for entry in allowed:
        entry = (entry or "").strip()
        if not entry:
            continue
        try:
            if "/" in entry:
                network = ipaddress.ip_network(entry, strict=False)
                if ip in network:
                    return True
            else:
                if ip == ipaddress.ip_address(entry):
                    return True
        except ValueError:
            continue
    return False
