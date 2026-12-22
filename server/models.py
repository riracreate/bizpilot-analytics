"""API contracts. Decimal amounts are serialized as strings, preserving cents."""

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel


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
