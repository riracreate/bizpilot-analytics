"""API contracts. Decimal amounts are serialized as strings, preserving cents."""

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field


class Dataset(BaseModel):
    id: int
    name: str
    currency: str


class Counts(BaseModel):
    users: int
    datasets: int
    products: int
    sales: int


class DatabaseReport(BaseModel):
    status: str
    result: int
    schema_ready: bool
    missing_tables: list[str]
    counts: Counts | None
    datasets: list[Dataset]


class SeedReport(BaseModel):
    status: str
    dataset: Dataset


class Sale(BaseModel):
    id: int
    sale_date: date
    product: str
    sku: str
    quantity: int
    unit_price: Decimal | None
    revenue: Decimal


class Totals(BaseModel):
    sale_count: int
    units: int
    revenue: Decimal


class ProductRevenue(BaseModel):
    product_id: int
    sku: str
    product: str
    units: int
    revenue: Decimal


class DailyRevenue(BaseModel):
    sale_date: date
    units: int
    revenue: Decimal


class SalesReport(BaseModel):
    dataset: Dataset | None
    sales: list[Sale]
    totals: Totals
    limit: int
    offset: int
    revenue_by_product: list[ProductRevenue]
    daily_trend: list[DailyRevenue]
    top_products: list[ProductRevenue]


class CSVError(BaseModel):
    row: int | None
    column: str
    message: str


class CSVPreviewRow(BaseModel):
    source_row: int
    sale_date: date
    product: str
    sku: str
    category: str = "Uncategorized"
    quantity: int
    unit_price: Decimal | None
    revenue: Decimal


class CSVReport(BaseModel):
    status: str
    dataset_id: int | None
    rows_inserted: int
    rows_read: int
    valid_rows: int
    skipped_blank_rows: int
    filename: str
    currency: str
    errors: list[CSVError]
    error_count: int
    warnings: list[str]
    preview: list[CSVPreviewRow]


class AnalyticsSummary(BaseModel):
    """Headline KPI metrics calculated on the server for a single dataset."""
    dataset: Dataset | None
    start_date: date | None
    end_date: date | None
    # Unfiltered date bounds for the dataset so the dashboard can guide date filtering.
    min_date: date | None
    max_date: date | None
    # Total Revenue: sum of stored line revenues across matching sales rows.
    total_revenue: Decimal
    # Total Orders: count of matching sales rows (each row is one transaction line).
    total_orders: int
    # Total Units: sum of item quantities across matching sales rows.
    total_units: int
    # Average Order Value (AOV): total_revenue divided by total_orders (0.00 when empty).
    average_order_value: Decimal


class TrendPoint(BaseModel):
    """Single day (YYYY-MM-DD) or month (YYYY-MM) bucket in a revenue trend."""
    period: str
    # Gross revenue collected during this time period.
    revenue: Decimal
    # Count of sales rows recorded in this period.
    orders: int
    # Total item units sold in this period.
    units: int


class RevenueTrendReport(BaseModel):
    dataset: Dataset | None
    granularity: Literal["daily", "monthly"]
    start_date: date | None
    end_date: date | None
    points: list[TrendPoint]


class TopProduct(BaseModel):
    """Product ranked by gross revenue within the selected dataset and date window."""
    product_id: int
    sku: str
    product: str
    category: str
    orders: int
    units: int
    revenue: Decimal


class TopProductsReport(BaseModel):
    dataset: Dataset | None
    start_date: date | None
    end_date: date | None
    limit: int
    products: list[TopProduct]


class CategoryRevenue(BaseModel):
    """Gross revenue and percentage share contributed by one product category."""
    category: str
    orders: int
    units: int
    revenue: Decimal
    # Server-calculated share of total filtered revenue (0.0 to 100.0).
    revenue_share_pct: Decimal


class CategoryBreakdownReport(BaseModel):
    dataset: Dataset | None
    start_date: date | None
    end_date: date | None
    categories: list[CategoryRevenue]


class HistoricalDay(BaseModel):
    """One recorded calendar day of historical sales revenue."""
    date: date
    actual_revenue: Decimal
    orders: int
    units: int


class ForecastDay(BaseModel):
    """One predicted future day with lower and upper confidence bounds."""
    date: date
    predicted_revenue: Decimal
    lower_bound: Decimal
    upper_bound: Decimal


class ProductForecast(BaseModel):
    """Forecast series and projected totals for one of the top 3 products."""
    product_id: int
    sku: str
    product: str
    category: str
    # Total recorded revenue for this product across the dataset.
    historical_revenue: Decimal
    # Sum of predicted daily revenue over the selected forecast horizon.
    projected_total_revenue: Decimal
    # Average predicted daily revenue over the selected forecast horizon.
    projected_daily_average: Decimal
    # Estimated daily revenue trend slope (positive = rising, negative = declining).
    daily_trend_slope: Decimal
    trend_direction: Literal["up", "down", "flat"]
    model_method: Literal["damped_linear_regression", "moving_average_baseline", "insufficient_data"]
    historical: list[HistoricalDay]
    forecast: list[ForecastDay]


class SalesForecastReport(BaseModel):
    """Sales forecast combining historical actuals, future predictions and top-3 products."""
    dataset: Dataset | None
    horizon_days: Literal[7, 30]
    model_method: Literal["damped_linear_regression", "moving_average_baseline", "insufficient_data"]
    # Prediction interval percentage (80%) derived from in-sample residual error.
    confidence_level: int
    # Calendar days in the calibration window (capped at 365 days).
    history_days: int
    # Days with actual recorded sales inside the calibration window.
    recorded_days: int
    historical_daily_average: Decimal
    projected_total_revenue: Decimal
    projected_daily_average: Decimal
    daily_trend_slope: Decimal
    trend_direction: Literal["up", "down", "flat"]
    historical: list[HistoricalDay]
    forecast: list[ForecastDay]
    top_product_forecasts: list[ProductForecast]


class ChatTurn(BaseModel):
    """Prior conversation message supplied for short multi-turn RAG context."""
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class AIChatRequest(BaseModel):
    """Request payload for POST /ai/chat."""
    question: str = Field(min_length=1, max_length=1000)
    dataset_id: int | None = Field(default=None, ge=1, le=2**63 - 1)
    start_date: date | None = None
    end_date: date | None = None
    history: list[ChatTurn] = Field(default_factory=list, max_length=10)


class RAGSource(BaseModel):
    """One SQL summary or forecast slice retrieved and passed as RAG context."""
    key: str
    title: str
    summary: str
    records: list[dict[str, str]]


class AIChatResponse(BaseModel):
    """Grounded AI response plus the exact database sources used to answer."""
    dataset: Dataset | None
    question: str
    answer: str
    intents: list[str]
    provider: str
    model: str
    used_external_llm: bool
    note: str | None = None
    sources: list[RAGSource]
