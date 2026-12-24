import asyncio
import os

import psycopg
import pytest
from httpx import ASGITransport, AsyncClient

from server import main


def request_health():
    """Send an HTTP request straight to FastAPI, without a listening web server."""
    async def get():
        transport = ASGITransport(app=main.app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.get("/api/health")

    return asyncio.run(get())


def test_check_reports_the_actual_result(monkeypatch):
    monkeypatch.delenv("BIZPILOT_DATABASE_URL", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(main, "check_database", lambda: 1)
    response = request_health()
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "status": "ok", "database": "PGlite", "query": "SELECT 1 AS result", "result": 1
    }


def test_database_url_fallback_and_postgres_scheme_normalization(monkeypatch):
    from server import database

    monkeypatch.delenv("BIZPILOT_DATABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgres://user:pass@db.example:5432/bizpilot")
    assert database.using_external_database() is True
    assert database.database_url() == "postgresql://user:pass@db.example:5432/bizpilot"

    monkeypatch.setattr(main, "check_database", lambda: 1)
    response = request_health()
    assert response.status_code == 200
    assert response.json()["database"] == "PostgreSQL"


def test_database_failure_does_not_leak_details(monkeypatch):
    def offline():
        raise psycopg.OperationalError("private-connection-details")

    monkeypatch.setenv("BIZPILOT_DATABASE_URL", "private-url")
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(main, "check_database", offline)
    response = request_health()
    assert response.status_code == 503
    assert response.json()["database"] == "PostgreSQL"
    assert response.json()["result"] is None
    assert "private" not in response.text


def test_wrong_result_is_unhealthy(monkeypatch):
    monkeypatch.setattr(main, "check_database", lambda: 0)
    assert request_health().status_code == 503


@pytest.mark.skipif(os.getenv("LIVE_DB") != "1", reason="Start the database and set LIVE_DB=1")
def test_live_database():
    response = request_health()
    assert response.status_code == 200
    assert response.json()["result"] == 1
