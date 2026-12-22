"""Run `python -m server.migrate` to create/upgrade tables without demo data."""

import psycopg

from .database import connect, initialize_schema


def main():
    try:
        with connect() as connection:
            initialize_schema(connection)
    except psycopg.Error:
        raise SystemExit("Schema setup failed. Check the database connection and permissions.") from None
    print("Phase 4 tables are ready.")


if __name__ == "__main__":
    main()
