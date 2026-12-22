"""Isolated unit tests for Phase 4 analytics routes and CSV category parsing."""

import asyncio
from datetime import date
from decimal import Decimal

import psycopg
import pytest
from httpx import ASGITransport, AsyncClient

from server import main
from server.csv_import import parse_csv
from server.database import DatasetNotFound, SchemaNotReady


def get(path: str):
    async def send():
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as client:
            return await client.get(path)
    return asyncio.run(send())


@pytest.mark.parametrize("path,function", [
    ("/analytics/summary", "fetch_analytics_summary"),
    ("/api/analytics/summary", "fetch_analytics_summary"),
    ("/analytics/revenue-trend", "fetch_revenue_trend"),
    ("/api/analytics/revenue-trend", "fetch_revenue_trend"),
    ("/analytics/top-products", "fetch_top_products"),
    ("/api/analytics/top-products", "fetch_top_products"),
    ("/analytics/category-breakdown", "fetch_category_breakdown"),
    ("/api/analytics/category-breakdown", "fetch_category_breakdown"),
])
def test_analytics_database_errors_are_sanitized(monkeypatch, path, function):
    def fail(*_args):
        raise psycopg.OperationalError("private-url password=secret raw-sales")
    monkeypatch.setattr(main, function, fail)
    response = get(path)
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"
    assert "private" not in response.text and "secret" not in response.text


@pytest.mark.parametrize("path,function,query", [
    ("/analytics/summary", "fetch_analytics_summary", "start_date=2026-02-10&end_date=2026-02-01"),
    ("/analytics/summary", "fetch_analytics_summary", "start_date=2026-02-30"),
    ("/analytics/summary", "fetch_analytics_summary", "dataset_id=0"),
    ("/analytics/revenue-trend", "fetch_revenue_trend", "granularity=weekly"),
    ("/analytics/revenue-trend", "fetch_revenue_trend", "start_date=2026-03-01&end_date=2026-02-01"),
    ("/analytics/top-products", "fetch_top_products", "limit=0"),
    ("/analytics/top-products", "fetch_top_products", "limit=21"),
    ("/analytics/top-products", "fetch_top_products", "start_date=2026-03-01&end_date=2026-02-01"),
    ("/analytics/category-breakdown", "fetch_category_breakdown", "end_date=not-a-date"),
    ("/analytics/category-breakdown", "fetch_category_breakdown", "dataset_id=1%3BDROP%20TABLE%20sales"),
])
def test_invalid_analytics_queries_are_rejected_before_sql(monkeypatch, path, function, query):
    def unexpected(*_args):
        pytest.fail("Invalid query parameters must be rejected before calling SQL")
    monkeypatch.setattr(main, function, unexpected)
    assert get(f"{path}?{query}").status_code == 422


@pytest.mark.parametrize("error,status", [(SchemaNotReady, 409), (DatasetNotFound, 404)])
@pytest.mark.parametrize("path,function", [
    ("/analytics/summary", "fetch_analytics_summary"),
    ("/analytics/revenue-trend", "fetch_revenue_trend"),
    ("/analytics/top-products", "fetch_top_products"),
    ("/analytics/category-breakdown", "fetch_category_breakdown"),
])
def test_actionable_analytics_errors(monkeypatch, path, function, error, status):
    def fail(*_args):
        raise error
    monkeypatch.setattr(main, function, fail)
    response = get(path)
    assert response.status_code == status
    assert response.json()["detail"]


@pytest.mark.parametrize("prefix", ["/analytics", "/api/analytics"])
def test_analytics_contracts_preserve_decimal_strings_and_filters(monkeypatch, prefix):
    dataset = {"id": 3, "name": "Q1 Sales", "currency": "USD"}

    def mock_summary(dataset_id, start_date, end_date):
        assert (dataset_id, start_date, end_date) == (3, date(2026, 1, 1), date(2026, 1, 31))
        return {
            "dataset": dataset, "start_date": start_date, "end_date": end_date,
            "min_date": date(2026, 1, 1), "max_date": date(2026, 2, 15),
            "total_revenue": Decimal("401.00"), "total_orders": 9,
            "total_units": 23, "average_order_value": Decimal("44.56"),
        }

    def mock_trend(dataset_id, start_date, end_date, granularity):
        assert (dataset_id, granularity) == (3, "monthly")
        return {
            "dataset": dataset, "granularity": granularity,
            "start_date": start_date, "end_date": end_date,
            "points": [{"period": "2026-01", "revenue": Decimal("401.00"), "orders": 9, "units": 23}],
        }

    def mock_top(dataset_id, start_date, end_date, limit):
        assert (dataset_id, limit) == (3, 5)
        return {
            "dataset": dataset, "start_date": start_date, "end_date": end_date, "limit": limit,
            "products": [{"product_id": 1, "sku": "BAG", "product": "Canvas bag", "category": "Accessories",
                          "orders": 3, "units": 6, "revenue": Decimal("150.00")}],
        }

    def mock_categories(dataset_id, start_date, end_date):
        assert dataset_id == 3
        return {
            "dataset": dataset, "start_date": start_date, "end_date": end_date,
            "categories": [{"category": "Accessories", "orders": 3, "units": 6,
                            "revenue": Decimal("150.00"), "revenue_share_pct": Decimal("37.4")}],
        }

    monkeypatch.setattr(main, "fetch_analytics_summary", mock_summary)
    monkeypatch.setattr(main, "fetch_revenue_trend", mock_trend)
    monkeypatch.setattr(main, "fetch_top_products", mock_top)
    monkeypatch.setattr(main, "fetch_category_breakdown", mock_categories)

    summary = get(f"{prefix}/summary?dataset_id=3&start_date=2026-01-01&end_date=2026-01-31")
    assert summary.status_code == 200
    assert summary.json()["total_revenue"] == "401.00"
    assert summary.json()["average_order_value"] == "44.56"

    trend = get(f"{prefix}/revenue-trend?dataset_id=3&granularity=monthly")
    assert trend.status_code == 200
    assert trend.json()["points"][0]["revenue"] == "401.00"

    top = get(f"{prefix}/top-products?dataset_id=3")
    assert top.status_code == 200
    assert top.json()["limit"] == 5 and top.json()["products"][0]["revenue"] == "150.00"

    cats = get(f"{prefix}/category-breakdown?dataset_id=3")
    assert cats.status_code == 200
    assert cats.json()["categories"][0]["revenue_share_pct"] == "37.4"


def test_csv_category_column_parsing_and_validation():
    parsed = parse_csv(
        b"date,product,quantity,revenue,category\n"
        b"2026-02-01,Desk lamp,2,49.90,  Home   Lighting \n"
        b"2026-02-02,Notebook,1,5.00,\n",
        "sales.csv", "USD",
    )
    assert parsed.error_count == 0
    assert parsed.rows[0].category == "Home Lighting"
    assert parsed.rows[1].category == "Uncategorized"
    assert not parsed.warnings

    too_long = parse_csv(
        b"date,product,quantity,revenue,category\n"
        + b"2026-02-01,Lamp,1,10.00," + (b"x" * 101) + b"\n",
        "sales.csv", "USD",
    )
    assert too_long.error_count == 1
    assert too_long.errors[0]["column"] == "category"
