"""One read-only query for the connection check. No business tables yet."""

import os

import psycopg

DEV_DATABASE = "postgresql://postgres@127.0.0.1:55432/postgres?sslmode=disable"
CHECK_SQL = "SELECT 1 AS result"


def check_database() -> int:
    url = os.environ.get("BIZPILOT_DATABASE_URL") or DEV_DATABASE
    with psycopg.connect(url, connect_timeout=3, autocommit=True) as connection:
        return connection.execute(CHECK_SQL).fetchone()[0]
