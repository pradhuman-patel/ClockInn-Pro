"""One trust policy for PostgreSQL clients, including admin scripts."""
import os
import ssl

from sqlalchemy.engine import make_url


def connection_options(url, *, sync=False):
    parsed = make_url(url)
    host = (parsed.host or "").lower().rstrip(".")
    if not host.endswith((".supabase.co", ".supabase.com")):
        return url, {}
    ca_file = os.getenv("SUPABASE_CA_FILE") or parsed.query.get("sslrootcert")
    # asyncpg and libpq accept different TLS arguments. Do not inherit weaker URL modes.
    clean = parsed.difference_update_query(["ssl", "sslmode", "sslrootcert"])
    if sync:
        opts = {"sslmode": "verify-full"}
        if ca_file:
            opts["sslrootcert"] = ca_file
        else:
            defaults = ssl.get_default_verify_paths()
            if defaults.cafile:
                opts["sslrootcert"] = defaults.cafile
    else:
        context = ssl.create_default_context()
        if ca_file:
            context.load_verify_locations(cafile=ca_file)
        opts = {"ssl": context}
    return clean.render_as_string(hide_password=False), opts
