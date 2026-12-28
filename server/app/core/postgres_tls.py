"""One trust policy for PostgreSQL clients, including admin scripts."""
import os
import ssl
from pathlib import Path

from sqlalchemy.engine import make_url


def connection_options(url, *, sync=False):
    parsed = make_url(url)
    host = (parsed.host or "").lower().rstrip(".")
    if not host.endswith((".supabase.co", ".supabase.com")):
        return url, {}
    ca_file = os.getenv("SUPABASE_CA_FILE") or parsed.query.get("sslrootcert")
    # Supabase public trust anchor from https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
    if not ca_file:
        ca_file = str(Path(__file__).with_name("supabase-prod-ca-2021.pem"))
    # asyncpg and libpq accept different TLS arguments. Do not inherit weaker URL modes.
    clean = parsed.difference_update_query(["ssl", "sslmode", "sslrootcert"])
    if sync:
        opts = {"sslmode": "verify-full", "sslrootcert": ca_file}
    else:
        context = ssl.create_default_context()
        context.load_verify_locations(cafile=ca_file)
        opts = {"ssl": context}
    return clean.render_as_string(hide_password=False), opts
