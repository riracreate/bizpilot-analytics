"""Vite forwards browser requests under /api to these FastAPI routes."""

import os
from datetime import date
from typing import Literal

import psycopg
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .ai_rag import generate_rag_response, plan_retrieval
from .database import (CHECK_SQL, DatasetNotFound, ProductConflict, SchemaNotReady, check_database,
                       fetch_analytics_summary, fetch_category_breakdown, fetch_revenue_trend,
                       fetch_sales, fetch_sales_forecast, fetch_top_products, import_csv,
                       inspect_database, retrieve_rag_context, seed_database, using_external_database)
from .csv_import import MAX_BYTES, parse_csv
from .models import (AIChatRequest, AIChatResponse, AnalyticsSummary, CSVReport,
                     CategoryBreakdownReport, DatabaseReport, RevenueTrendReport,
                     SalesForecastReport, SalesReport, SeedReport, TopProductsReport)

app = FastAPI(title="BizPilot API", version="0.7.0")


@app.middleware("http")
async def no_cache(request: Request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(psycopg.Error)
async def database_error(_request: Request, _error: psycopg.Error):
    return JSONResponse(status_code=503, content={
        "detail": "Database operation failed. Check the connection and schema."
    })


@app.exception_handler(SchemaNotReady)
async def schema_error(_request: Request, _error: SchemaNotReady):
    return JSONResponse(status_code=409, content={
        "detail": "Database tables are not ready. Seed sample data or run the schema setup."
    })


@app.exception_handler(DatasetNotFound)
async def dataset_error(_request: Request, _error: DatasetNotFound):
    return JSONResponse(status_code=404, content={"detail": "Dataset not found."})


class Health(BaseModel):
    status: str
    database: str
    query: str
    result: int | None


@app.get("/api/health", response_model=Health, responses={503: {"model": Health}})
def health(response: Response) -> Health:
    """Check SQL connectivity without returning the connection string or credentials."""
    response.headers["Cache-Control"] = "no-store"
    database = "PostgreSQL" if using_external_database() else "PGlite"
    try:
        result = check_database()
    except psycopg.Error:
        result = None
    if result != 1:
        response.status_code = 503
        return Health(status="unavailable", database=database, query=CHECK_SQL, result=None)
    return Health(status="ok", database=database, query=CHECK_SQL, result=result)


@app.get("/api/database", response_model=DatabaseReport)
def database_status():
    """Read connectivity, table readiness, row counts and available datasets."""
    return inspect_database()


@app.post("/api/database/seed", response_model=SeedReport)
def seed_sample_data():
    """Create the schema and add fictional sample data; safe to repeat."""
    return seed_database()


@app.get("/api/sales", response_model=SalesReport)
def sales(dataset_id: int | None = Query(default=None, ge=1, le=2**63 - 1),
          limit: int = Query(default=20, ge=1, le=100),
          offset: int = Query(default=0, ge=0, le=2**63 - 1)):
    """Read one dataset (first by ID by default); summaries cover all its rows."""
    return fetch_sales(dataset_id, limit, offset)


@app.post("/upload/csv", response_model=CSVReport)
@app.post("/api/upload/csv", response_model=CSVReport)
def upload_csv(response: Response, file: UploadFile = File(...),
               currency: str = Form(default="USD"), preview: bool = Query(default=False)):
    """Preview validates without writes. Confirm resends and revalidates the same file."""
    content = file.file.read(MAX_BYTES + 1)
    parsed = parse_csv(content, file.filename or "", currency)
    if parsed.error_count:
        response.status_code = 413 if len(content) > MAX_BYTES else 422
        return parsed.summary()
    if preview:
        return parsed.summary()
    try:
        result = import_csv(parsed)
    except ProductConflict as error:
        parsed.error(error.row, "sku", "This SKU already belongs to a different product name. Correct the SKU or name before importing.")
        response.status_code = 422
        return parsed.summary()
    response.status_code = 201 if result["status"] == "imported" else 200
    return {**parsed.summary(), **result}


def _validate_date_range(start_date: date | None, end_date: date | None):
    if start_date and end_date and start_date > end_date:
        raise HTTPException(status_code=422, detail="start_date cannot be after end_date.")


@app.get("/analytics/summary", response_model=AnalyticsSummary)
@app.get("/api/analytics/summary", response_model=AnalyticsSummary)
def analytics_summary(
    dataset_id: int | None = Query(default=None, ge=1, le=2**63 - 1),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
):
    """Return total revenue, total orders, total units and average order value (AOV)."""
    _validate_date_range(start_date, end_date)
    return fetch_analytics_summary(dataset_id, start_date, end_date)


@app.get("/analytics/revenue-trend", response_model=RevenueTrendReport)
@app.get("/api/analytics/revenue-trend", response_model=RevenueTrendReport)
def analytics_revenue_trend(
    dataset_id: int | None = Query(default=None, ge=1, le=2**63 - 1),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    granularity: Literal["daily", "monthly"] = Query(default="daily"),
):
    """Return chronological daily or monthly revenue totals for the selected dataset."""
    _validate_date_range(start_date, end_date)
    return fetch_revenue_trend(dataset_id, start_date, end_date, granularity)


@app.get("/analytics/top-products", response_model=TopProductsReport)
@app.get("/api/analytics/top-products", response_model=TopProductsReport)
def analytics_top_products(
    dataset_id: int | None = Query(default=None, ge=1, le=2**63 - 1),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    limit: int = Query(default=5, ge=1, le=20),
):
    """Return the top 5 (configurable up to 20) products ranked by gross revenue."""
    _validate_date_range(start_date, end_date)
    return fetch_top_products(dataset_id, start_date, end_date, limit)


@app.get("/analytics/category-breakdown", response_model=CategoryBreakdownReport)
@app.get("/api/analytics/category-breakdown", response_model=CategoryBreakdownReport)
def analytics_category_breakdown(
    dataset_id: int | None = Query(default=None, ge=1, le=2**63 - 1),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
):
    """Return gross revenue and percentage share grouped by product category."""
    _validate_date_range(start_date, end_date)
    return fetch_category_breakdown(dataset_id, start_date, end_date)


@app.get("/forecast/sales", response_model=SalesForecastReport)
@app.get("/api/forecast/sales", response_model=SalesForecastReport)
def forecast_sales(
    dataset_id: int | None = Query(default=None, ge=1, le=2**63 - 1),
    horizon: int = Query(default=7, description="Forecast horizon in days (7 or 30)."),
):
    """Predict future daily sales revenue (7 or 30 days) with confidence bounds and top-3 products."""
    if horizon not in (7, 30):
        raise HTTPException(status_code=422, detail="Forecast horizon must be 7 or 30 days.")
    return fetch_sales_forecast(dataset_id, horizon)


@app.post("/ai/chat", response_model=AIChatResponse)
@app.post("/api/ai/chat", response_model=AIChatResponse)
def ai_chat(payload: AIChatRequest):
    """Answer sales questions with RAG: retrieve SQL facts -> augment prompt -> generate & cite."""
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question cannot be blank.")
    _validate_date_range(payload.start_date, payload.end_date)

    # Step 1 (Retrieve plan): choose only the SQL summaries and forecasts relevant to the question.
    plan = plan_retrieval(question)
    # Step 2 (Retrieve): fetch grounded metrics in one read-only PostgreSQL transaction.
    retrieved = retrieve_rag_context(
        dataset_id=payload.dataset_id,
        start_date=payload.start_date,
        end_date=payload.end_date,
        intents=plan["intents"],
        forecast_horizon=plan["forecast_horizon"],
        trend_granularity=plan["trend_granularity"],
    )
    # Steps 3 & 4 (Augment + Generate + Cite): send context to LLM (or grounded fallback) with sources.
    history = [turn.model_dump() for turn in payload.history]
    return generate_rag_response(question, retrieved, plan["intents"], history)
