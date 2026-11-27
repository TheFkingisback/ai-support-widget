"""Stage a production runtime against the independent FKB writer endpoint."""
import os
from pathlib import Path
import sys
from urllib.parse import quote, urlsplit, urlunsplit


def render(source, target, redis_password):
    values = {}
    for line in source.read_text().splitlines():
        key, sep, value = line.partition("=")
        if not sep or key in values:
            raise ValueError("Malformed runtime environment")
        if key not in {"PATH", "NODE_VERSION", "YARN_VERSION"}:
            values[key] = value
    for key in ("WIDGET_JWT_SECRET", "ADMIN_JWT_SECRET", "TOKEN_ENCRYPTION_KEY", "OPENROUTER_API_KEY"):
        if not values.get(key):
            raise ValueError("Missing " + key)
    pg = urlsplit(values["DATABASE_URL"])
    cache = urlsplit(values["REDIS_URL"])
    if pg.scheme not in {"postgres", "postgresql"} or cache.scheme != "redis" or not pg.password:
        raise ValueError("Unexpected legacy database or queue URL")
    # The local, isolated bridge ends at a pinned and authenticated SSH transport for remote hops.
    values["DATABASE_URL"] = urlunsplit(pg._replace(netloc=pg.netloc.rsplit("@", 1)[0]+"@support-writer:5432"))
    values["REDIS_URL"] = urlunsplit(cache._replace(netloc=":"+quote(redis_password, safe="")+"@support-writer:6379"))
    tmp = target.with_suffix(".new")
    with open(tmp, "w", opener=lambda path, flags: os.open(path, flags, 0o600)) as out:
        for key, value in values.items():
            out.write(f"{key}={value}\n")
    tmp.replace(target)


if __name__ == "__main__":
    render(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]).read_text().strip())
