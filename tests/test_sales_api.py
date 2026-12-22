import asyncio

import psycopg
import pytest
from httpx import ASGITransport, AsyncClient

from server import main
from server.database import DatasetNotFound, SchemaNotReady


def request(path, method="GET"):
    async def send():
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as client:
            return await client.request(method, path)
    return asyncio.run(send())


@pytest.mark.parametrize("path,function,method", [
    ("/api/database", "inspect_database", "GET"),
    ("/api/database/seed", "seed_database", "POST"),
    ("/api/sales", "fetch_sales", "GET"),
])
def test_database_errors_are_sanitized(monkeypatch, path, function, method):
    def fail(*_args):
        raise psycopg.OperationalError("private-url password=secret raw-business-data")
    monkeypatch.setattr(main, function, fail)
    response = request(path, method)
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"
    assert "private" not in response.text and "secret" not in response.text


@pytest.mark.parametrize("query", [
    "limit=0", "limit=101", "offset=-1", "dataset_id=0", "dataset_id=abc",
    "dataset_id=9223372036854775808", "offset=9223372036854775808",
    "dataset_id=1%3BDROP%20TABLE%20sales",
])
def test_invalid_query_does_not_reach_database(monkeypatch, query):
    def unexpected(*_args):
        pytest.fail("Invalid input must be rejected before running SQL")
    monkeypatch.setattr(main, "fetch_sales", unexpected)
    assert request(f"/api/sales?{query}").status_code == 422


@pytest.mark.parametrize("error,status", [(SchemaNotReady, 409), (DatasetNotFound, 404)])
def test_actionable_sales_errors(monkeypatch, error, status):
    def fail(*_args):
        raise error
    monkeypatch.setattr(main, "fetch_sales", fail)
    response = request("/api/sales")
    assert response.status_code == status
    assert response.json()["detail"]


def test_sales_contract_preserves_decimal_strings_and_pagination(monkeypatch):
    from decimal import Decimal

    def fetch(dataset_id, limit, offset):
        assert (dataset_id, limit, offset) == (7, 2, 4)
        return {
            "dataset": {"id": 7, "name": "Example", "currency": "USD"},
            "sales": [{"id": 1, "sale_date": "2026-01-01", "product": "Example",
                       "sku": "EX", "quantity": 3, "unit_price": Decimal("0.10"),
                       "revenue": Decimal("0.30")}],
            "totals": {"sale_count": 8, "units": 24, "revenue": Decimal("2.40")},
            "limit": limit, "offset": offset,
            "revenue_by_product": [], "daily_trend": [], "top_products": [],
        }
    monkeypatch.setattr(main, "fetch_sales", fetch)
    response = request("/api/sales?dataset_id=7&limit=2&offset=4")
    assert response.status_code == 200
    assert response.json()["sales"][0]["revenue"] == "0.30"
    assert response.json()["totals"]["revenue"] == "2.40"


def test_seeding_requires_post():
    assert request("/api/database/seed").status_code == 405
