"""Isolated unit tests for the Phase 5 forecasting engine and FastAPI endpoint."""

import asyncio
from datetime import date, timedelta
from decimal import Decimal

import psycopg
import pytest
from httpx import ASGITransport, AsyncClient

from server import main
from server.database import DatasetNotFound, SchemaNotReady
from server.forecasting import build_forecast


def get(path: str):
    async def send():
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as client:
            return await client.get(path)
    return asyncio.run(send())


def test_forecast_engine_handles_empty_and_short_series():
    empty = build_forecast([], horizon=7)
    assert empty["model_method"] == "insufficient_data"
    assert empty["historical"] == [] and empty["forecast"] == []
    assert empty["projected_total_revenue"] == Decimal("0.00")

    two_days = build_forecast([
        {"sale_date": date(2026, 2, 1), "revenue": Decimal("40.00"), "orders": 2, "units": 3},
        {"sale_date": date(2026, 2, 2), "revenue": Decimal("60.00"), "orders": 3, "units": 5},
    ], horizon=7)
    assert two_days["model_method"] == "moving_average_baseline"
    assert len(two_days["forecast"]) == 7
    assert two_days["forecast"][0]["date"] == date(2026, 2, 3)
    assert two_days["forecast"][0]["predicted_revenue"] == Decimal("50.00")
    assert two_days["projected_total_revenue"] == Decimal("350.00")
    for pt in two_days["forecast"]:
        assert Decimal("0.00") <= pt["lower_bound"] <= pt["predicted_revenue"] <= pt["upper_bound"]


def test_forecast_engine_damped_regression_upward_and_downward_bounds():
    start = date(2026, 1, 1)
    rising_rows = [
        {"sale_date": start + timedelta(days=i), "revenue": Decimal(str(50 + i * 10 + (5 if i % 2 else -5))),
         "orders": 2, "units": 4}
        for i in range(6)
    ]
    rising = build_forecast(rising_rows, horizon=30)
    assert rising["model_method"] == "damped_linear_regression"
    assert rising["trend_direction"] == "up"
    assert rising["daily_trend_slope"] > Decimal("0.00")
    assert len(rising["forecast"]) == 30
    assert rising["forecast"][0]["date"] == date(2026, 1, 7)
    assert rising["forecast"][-1]["date"] == date(2026, 2, 5)
    # Damped trend tapers: marginal gain at day 30 is smaller than gain at day 2.
    early_step = rising["forecast"][1]["predicted_revenue"] - rising["forecast"][0]["predicted_revenue"]
    late_step = rising["forecast"][-1]["predicted_revenue"] - rising["forecast"][-2]["predicted_revenue"]
    assert late_step <= early_step
    # Prediction band widens as forecast horizon grows and stays ordered.
    first_width = rising["forecast"][0]["upper_bound"] - rising["forecast"][0]["lower_bound"]
    last_width = rising["forecast"][-1]["upper_bound"] - rising["forecast"][-1]["lower_bound"]
    assert last_width >= first_width
    for pt in rising["forecast"]:
        assert Decimal("0.00") <= pt["lower_bound"] <= pt["predicted_revenue"] <= pt["upper_bound"]

    # Steep downward trend never produces negative revenue or negative lower bounds.
    falling_rows = [
        {"sale_date": start + timedelta(days=i), "revenue": Decimal(str(max(5, 100 - i * 30))),
         "orders": 1, "units": 1}
        for i in range(4)
    ]
    falling = build_forecast(falling_rows, horizon=30)
    assert falling["trend_direction"] == "down"
    assert all(pt["predicted_revenue"] >= Decimal("0.00") and pt["lower_bound"] >= Decimal("0.00")
               for pt in falling["forecast"])


def test_forecast_engine_aligns_product_to_dataset_calendar_window():
    # Product sold 100.00 across 2 recorded days inside a 5-day dataset window -> 20.00/day avg.
    rows = [
        {"sale_date": date(2026, 1, 2), "revenue": Decimal("40.00"), "orders": 1, "units": 2},
        {"sale_date": date(2026, 1, 4), "revenue": Decimal("60.00"), "orders": 1, "units": 3},
    ]
    result = build_forecast(
        rows, horizon=7, window_start=date(2026, 1, 1), window_end=date(2026, 1, 5)
    )
    assert result["history_days"] == 5
    assert result["recorded_days"] == 2
    assert result["historical_daily_average"] == Decimal("20.00")
    assert result["forecast"][0]["date"] == date(2026, 1, 6)


@pytest.mark.parametrize("query", [
    "horizon=0", "horizon=14", "horizon=-7", "horizon=abc",
    "dataset_id=0", "dataset_id=abc", "dataset_id=1%3BDROP%20TABLE%20sales",
])
def test_invalid_forecast_queries_rejected_before_sql(monkeypatch, query):
    def unexpected(*_args):
        pytest.fail("Invalid forecast parameters must be rejected before calling SQL")
    monkeypatch.setattr(main, "fetch_sales_forecast", unexpected)
    assert get(f"/forecast/sales?{query}").status_code == 422


@pytest.mark.parametrize("path", ["/forecast/sales", "/api/forecast/sales"])
def test_forecast_database_errors_are_sanitized(monkeypatch, path):
    def fail(*_args):
        raise psycopg.OperationalError("private-db-secret")
    monkeypatch.setattr(main, "fetch_sales_forecast", fail)
    response = get(path)
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"
    assert "private" not in response.text and "secret" not in response.text


@pytest.mark.parametrize("error,status", [(SchemaNotReady, 409), (DatasetNotFound, 404)])
def test_actionable_forecast_errors(monkeypatch, error, status):
    def fail(*_args):
        raise error
    monkeypatch.setattr(main, "fetch_sales_forecast", fail)
    response = get("/forecast/sales")
    assert response.status_code == status
    assert response.json()["detail"]


@pytest.mark.parametrize("path", ["/forecast/sales", "/api/forecast/sales"])
def test_forecast_route_aliases_preserve_decimal_strings(monkeypatch, path):
    def mock_forecast(dataset_id, horizon):
        assert (dataset_id, horizon) == (2, 30)
        return {
            "dataset": {"id": 2, "name": "Demo", "currency": "USD"},
            "horizon_days": 30,
            "model_method": "damped_linear_regression",
            "confidence_level": 80,
            "history_days": 5,
            "recorded_days": 5,
            "historical_daily_average": Decimal("80.20"),
            "projected_total_revenue": Decimal("3075.10"),
            "projected_daily_average": Decimal("102.50"),
            "daily_trend_slope": Decimal("3.35"),
            "trend_direction": "up",
            "historical": [{"date": date(2026, 1, 5), "actual_revenue": Decimal("75.00"), "orders": 1, "units": 3}],
            "forecast": [{"date": date(2026, 1, 6), "predicted_revenue": Decimal("89.75"),
                          "lower_bound": Decimal("44.95"), "upper_bound": Decimal("134.55")}],
            "top_product_forecasts": [],
        }

    monkeypatch.setattr(main, "fetch_sales_forecast", mock_forecast)
    response = get(f"{path}?dataset_id=2&horizon=30")
    assert response.status_code == 200
    body = response.json()
    assert body["horizon_days"] == 30
    assert body["projected_total_revenue"] == "3075.10"
    assert body["forecast"][0]["predicted_revenue"] == "89.75"
    assert body["forecast"][0]["lower_bound"] == "44.95"
    assert body["forecast"][0]["upper_bound"] == "134.55"
