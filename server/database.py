"""PostgreSQL access and server-side business queries for the local workspace."""

import os
from datetime import date
from decimal import Decimal
from pathlib import Path

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .csv_import import ParsedCSV
from .forecasting import build_forecast

DEV_DATABASE = "postgresql://postgres@127.0.0.1:55432/postgres?sslmode=disable"
CHECK_SQL = "SELECT 1 AS result"
SQL_DIR = Path(__file__).with_name("sql")
TABLES = ("users", "datasets", "products", "sales")


class SchemaNotReady(Exception):
    pass


class DatasetNotFound(Exception):
    pass


def database_url() -> str:
    """Resolve the database URL from env vars (BIZPILOT_DATABASE_URL or DATABASE_URL) or local PGlite."""
    raw = (os.environ.get("BIZPILOT_DATABASE_URL") or os.environ.get("DATABASE_URL") or "").strip()
    if not raw:
        return DEV_DATABASE
    # Cloud hosts like Render/Railway may emit postgres://; psycopg accepts postgresql:// consistently.
    if raw.startswith("postgres://"):
        return "postgresql://" + raw[len("postgres://"):]
    return raw


def using_external_database() -> bool:
    return bool((os.environ.get("BIZPILOT_DATABASE_URL") or os.environ.get("DATABASE_URL") or "").strip())


def connect():
    connection = psycopg.connect(database_url(), connect_timeout=3, row_factory=dict_row)
    try:
        # PGlite shares an engine across socket clients. Keep settings local to the
        # transaction so a previous client's search_path cannot redirect our tables.
        connection.execute("SET LOCAL search_path TO public")
        connection.execute("SET LOCAL statement_timeout = '5s'")
    except psycopg.Error:
        connection.close()
        raise
    return connection


def check_database() -> int:
    with connect() as connection:
        return connection.execute(CHECK_SQL).fetchone()["result"]


def missing_tables(connection) -> list[str]:
    return [table for table in TABLES if connection.execute(
        "SELECT to_regclass(%s) AS table_name", (table,)
    ).fetchone()["table_name"] is None]


def inspect_database() -> dict:
    with connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        result = connection.execute(CHECK_SQL).fetchone()["result"]
        missing = missing_tables(connection)
        counts = None
        datasets = []
        if not missing:
            # Table names come only from our fixed allowlist, never from request input.
            counts = {table: connection.execute(
                psycopg.sql.SQL("SELECT COUNT(*) AS count FROM {}").format(
                    psycopg.sql.Identifier(table)
                )
            ).fetchone()["count"] for table in TABLES}
            datasets = connection.execute(
                "SELECT id, name, currency FROM datasets ORDER BY id"
            ).fetchall()
        return {"status": "ok", "result": result, "schema_ready": not missing,
                "missing_tables": missing, "counts": counts, "datasets": datasets}


def initialize_schema(connection):
    # Serialize concurrent setup/seed requests; the lock is released at transaction end.
    connection.execute("SELECT pg_advisory_xact_lock(20482026)")
    connection.execute((SQL_DIR / "schema.sql").read_text())
    connection.execute((SQL_DIR / "phase3_csv.sql").read_text())
    connection.execute((SQL_DIR / "phase4_analytics.sql").read_text())


def seed_database() -> dict:
    # DDL and all inserts commit together. Any failure rolls the whole operation back.
    with connect() as connection:
        initialize_schema(connection)
        connection.execute((SQL_DIR / "seed.sql").read_text())
        # Assign fictional categories to freshly seeded demo products without altering Phase 2 seed.sql.
        connection.execute((SQL_DIR / "phase4_analytics.sql").read_text())
        dataset = connection.execute("""
            SELECT d.id, d.name, d.currency FROM datasets d
            JOIN users u ON u.id = d.user_id
            WHERE u.local_key = 'local-owner' AND d.source_key = 'bizpilot-demo-v1'
        """).fetchone()
        return {"status": "ok", "dataset": dataset}


class ProductConflict(Exception):
    def __init__(self, row: int):
        self.row = row


def import_csv(parsed: ParsedCSV) -> dict:
    """All metadata, products and sales commit together; retries reuse the dataset."""
    if parsed.error_count or not parsed.rows:
        raise ValueError("Only validated, non-empty CSV data may be imported.")
    with connect() as connection:
        initialize_schema(connection)
        connection.execute("""
            INSERT INTO users (local_key, display_name) VALUES ('local-owner', 'Local owner')
            ON CONFLICT (local_key) DO NOTHING
        """)
        owner = connection.execute("SELECT id FROM users WHERE local_key = 'local-owner'").fetchone()["id"]
        existing = connection.execute(
            "SELECT id FROM datasets WHERE user_id = %s AND source_key = %s",
            (owner, parsed.source_key),
        ).fetchone()
        if existing:
            return {"status": "already_imported", "dataset_id": existing["id"], "rows_inserted": 0}

        # Reject conflicting product names without overwriting historical product identities.
        products = connection.execute(
            "SELECT sku, name FROM products WHERE user_id = %s AND sku = ANY(%s)",
            (owner, list({row.sku for row in parsed.rows})),
        ).fetchall()
        names = {product["sku"]: product["name"].casefold() for product in products}
        for row in parsed.rows:
            if row.sku in names and names[row.sku] != row.product.casefold():
                raise ProductConflict(row.source_row)

        dataset_id = connection.execute("""
            INSERT INTO datasets (user_id, source_key, name, currency, source_type,
                                  original_filename, file_size, row_count)
            VALUES (%s, %s, %s, %s, 'csv', %s, %s, %s) RETURNING id
        """, (owner, parsed.source_key, parsed.filename, parsed.currency, parsed.filename,
              parsed.file_size, len(parsed.rows))).fetchone()["id"]
        params = {"user_id": owner, "dataset_id": dataset_id,
                  "rows": Jsonb([row.json_row() for row in parsed.rows])}
        connection.execute((SQL_DIR / "import_products.sql").read_text(), params)
        inserted = connection.execute((SQL_DIR / "import_sales.sql").read_text(), params).rowcount
        if inserted != len(parsed.rows):
            # Fail closed if a join ever loses a row, rolling back the entire transaction.
            raise psycopg.IntegrityError("CSV import row count mismatch")
        return {"status": "imported", "dataset_id": dataset_id, "rows_inserted": inserted}


def _resolve_dataset(connection, dataset_id: int | None) -> dict | None:
    if missing_tables(connection):
        raise SchemaNotReady
    if dataset_id is None:
        return connection.execute(
            "SELECT id, name, currency FROM datasets ORDER BY id LIMIT 1"
        ).fetchone()
    dataset = connection.execute(
        "SELECT id, name, currency FROM datasets WHERE id = %s", (dataset_id,)
    ).fetchone()
    if dataset is None:
        raise DatasetNotFound
    return dataset


def _has_product_category(connection) -> bool:
    """Detect whether the Phase 4 category column has been applied yet."""
    return connection.execute("""
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('products')
          AND attname = 'category'
          AND NOT attisdropped
    """).fetchone() is not None


def fetch_sales(dataset_id: int | None, limit: int, offset: int) -> dict:
    with connect() as connection:
        # Rows and summaries describe the same snapshot even if another request writes.
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        dataset = _resolve_dataset(connection, dataset_id)
        params = {"dataset_id": dataset["id"] if dataset else None,
                  "limit": limit, "offset": offset}
        totals = connection.execute("""
            SELECT COUNT(*) AS sale_count, COALESCE(SUM(quantity), 0) AS units,
                   COALESCE(SUM(revenue), 0.00) AS revenue
            FROM sales WHERE dataset_id = %(dataset_id)s
        """, params).fetchone()
        rows = connection.execute("""
            SELECT s.id, s.sale_date, p.name AS product, p.sku,
                   s.quantity, s.unit_price, s.revenue
            FROM sales s JOIN products p ON p.id = s.product_id
            WHERE s.dataset_id = %(dataset_id)s
            ORDER BY s.sale_date DESC, s.id DESC
            LIMIT %(limit)s OFFSET %(offset)s
        """, params).fetchall()
        summaries = {name: connection.execute(
            (SQL_DIR / f"{name}.sql").read_text(), params
        ).fetchall() for name in ("revenue_by_product", "daily_trend", "top_products")}
        return {"dataset": dataset, "sales": rows, "totals": totals,
                "limit": limit, "offset": offset, **summaries}


def fetch_analytics_summary(dataset_id: int | None, start_date: date | None,
                            end_date: date | None) -> dict:
    """Compute Total Revenue, Total Orders, Total Units and AOV in SQL."""
    with connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        dataset = _resolve_dataset(connection, dataset_id)
        if dataset is None:
            return {
                "dataset": None, "start_date": start_date, "end_date": end_date,
                "min_date": None, "max_date": None,
                "total_revenue": Decimal("0.00"), "total_orders": 0,
                "total_units": 0, "average_order_value": Decimal("0.00"),
            }
        params = {"dataset_id": dataset["id"], "start_date": start_date, "end_date": end_date}
        metrics = connection.execute(
            (SQL_DIR / "analytics_summary.sql").read_text(), params
        ).fetchone()
        bounds = connection.execute(
            "SELECT MIN(sale_date) AS min_date, MAX(sale_date) AS max_date FROM sales WHERE dataset_id = %s",
            (dataset["id"],),
        ).fetchone()
        return {
            "dataset": dataset, "start_date": start_date, "end_date": end_date,
            "min_date": bounds["min_date"], "max_date": bounds["max_date"],
            **metrics,
        }


def fetch_revenue_trend(dataset_id: int | None, start_date: date | None,
                        end_date: date | None, granularity: str = "daily") -> dict:
    """Return chronological daily or monthly revenue buckets from SQL."""
    sql_file = ("analytics_revenue_trend_monthly.sql"
                if granularity == "monthly" else "analytics_revenue_trend_daily.sql")
    with connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        dataset = _resolve_dataset(connection, dataset_id)
        if dataset is None:
            return {"dataset": None, "granularity": granularity,
                    "start_date": start_date, "end_date": end_date, "points": []}
        params = {"dataset_id": dataset["id"], "start_date": start_date, "end_date": end_date}
        points = connection.execute((SQL_DIR / sql_file).read_text(), params).fetchall()
        return {"dataset": dataset, "granularity": granularity,
                "start_date": start_date, "end_date": end_date, "points": points}


def fetch_top_products(dataset_id: int | None, start_date: date | None,
                       end_date: date | None, limit: int = 5) -> dict:
    """Rank top N products (default 5) by gross revenue within the date range."""
    with connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        dataset = _resolve_dataset(connection, dataset_id)
        if dataset is None:
            return {"dataset": None, "start_date": start_date, "end_date": end_date,
                    "limit": limit, "products": []}
        params = {"dataset_id": dataset["id"], "start_date": start_date,
                  "end_date": end_date, "limit": limit}
        if _has_product_category(connection):
            products = connection.execute(
                (SQL_DIR / "analytics_top_products.sql").read_text(), params
            ).fetchall()
        else:
            # Read-only compatibility fallback for Phase 3 databases before migration.
            products = connection.execute("""
                SELECT p.id AS product_id, p.sku, p.name AS product, 'Uncategorized' AS category,
                       COUNT(*) AS orders, SUM(s.quantity) AS units, SUM(s.revenue) AS revenue
                FROM sales s JOIN products p ON p.id = s.product_id
                WHERE s.dataset_id = %(dataset_id)s
                  AND (%(start_date)s::date IS NULL OR s.sale_date >= %(start_date)s::date)
                  AND (%(end_date)s::date IS NULL OR s.sale_date <= %(end_date)s::date)
                GROUP BY p.id, p.sku, p.name
                ORDER BY revenue DESC, p.id ASC
                LIMIT %(limit)s
            """, params).fetchall()
        return {"dataset": dataset, "start_date": start_date, "end_date": end_date,
                "limit": limit, "products": products}


def fetch_category_breakdown(dataset_id: int | None, start_date: date | None,
                             end_date: date | None) -> dict:
    """Aggregate gross revenue and percentage share by product category."""
    with connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        dataset = _resolve_dataset(connection, dataset_id)
        if dataset is None:
            return {"dataset": None, "start_date": start_date, "end_date": end_date,
                    "categories": []}
        params = {"dataset_id": dataset["id"], "start_date": start_date, "end_date": end_date}
        if _has_product_category(connection):
            categories = connection.execute(
                (SQL_DIR / "analytics_category_breakdown.sql").read_text(), params
            ).fetchall()
        else:
            # Read-only compatibility fallback for Phase 3 databases before migration.
            categories = connection.execute("""
                SELECT 'Uncategorized' AS category, COUNT(*) AS orders,
                       SUM(s.quantity) AS units, SUM(s.revenue) AS revenue,
                       CASE WHEN SUM(s.revenue) = 0 THEN 0.0 ELSE 100.0 END AS revenue_share_pct
                FROM sales s
                WHERE s.dataset_id = %(dataset_id)s
                  AND (%(start_date)s::date IS NULL OR s.sale_date >= %(start_date)s::date)
                  AND (%(end_date)s::date IS NULL OR s.sale_date <= %(end_date)s::date)
                HAVING COUNT(*) > 0
            """, params).fetchall()
        return {"dataset": dataset, "start_date": start_date, "end_date": end_date,
                "categories": categories}


def fetch_sales_forecast(dataset_id: int | None, horizon: int = 7) -> dict:
    """Load daily history in one read-only snapshot and compute overall + top-3 forecasts."""
    with connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        dataset = _resolve_dataset(connection, dataset_id)
        if dataset is None:
            empty = build_forecast([], horizon)
            return {"dataset": None, "horizon_days": horizon, **empty, "top_product_forecasts": []}

        params = {"dataset_id": dataset["id"]}
        daily_rows = connection.execute(
            (SQL_DIR / "forecast_daily_revenue.sql").read_text(), params
        ).fetchall()

        if not daily_rows:
            empty = build_forecast([], horizon)
            return {"dataset": dataset, "horizon_days": horizon, **empty, "top_product_forecasts": []}

        if _has_product_category(connection):
            product_rows = connection.execute(
                (SQL_DIR / "forecast_top_products_daily.sql").read_text(), params
            ).fetchall()
        else:
            product_rows = connection.execute("""
                WITH ranked AS (
                    SELECT p.id AS product_id, p.sku, p.name AS product,
                           'Uncategorized' AS category, SUM(s.revenue) AS total_revenue
                    FROM sales s JOIN products p ON p.id = s.product_id
                    WHERE s.dataset_id = %(dataset_id)s
                    GROUP BY p.id, p.sku, p.name
                    ORDER BY total_revenue DESC, p.id ASC
                    LIMIT 3
                )
                SELECT r.product_id, r.sku, r.product, r.category, r.total_revenue,
                       s.sale_date, COUNT(*) AS orders, SUM(s.quantity) AS units,
                       SUM(s.revenue) AS revenue
                FROM ranked r
                JOIN sales s ON s.product_id = r.product_id AND s.dataset_id = %(dataset_id)s
                GROUP BY r.product_id, r.sku, r.product, r.category, r.total_revenue, s.sale_date
                ORDER BY r.total_revenue DESC, r.product_id ASC, s.sale_date ASC
            """, params).fetchall()

    window_start = daily_rows[0]["sale_date"]
    window_end = daily_rows[-1]["sale_date"]
    overall = build_forecast(daily_rows, horizon, window_start=window_start, window_end=window_end)

    # Group daily rows by top-3 product (preserving SQL revenue rank order).
    grouped: dict[int, dict] = {}
    for row in product_rows:
        pid = row["product_id"]
        if pid not in grouped:
            grouped[pid] = {
                "product_id": pid,
                "sku": row["sku"],
                "product": row["product"],
                "category": row["category"],
                "historical_revenue": row["total_revenue"],
                "rows": [],
            }
        grouped[pid]["rows"].append(row)

    top_product_forecasts = []
    for item in grouped.values():
        product_result = build_forecast(
            item["rows"], horizon, window_start=window_start, window_end=window_end
        )
        top_product_forecasts.append({
            "product_id": item["product_id"],
            "sku": item["sku"],
            "product": item["product"],
            "category": item["category"],
            "historical_revenue": item["historical_revenue"],
            "projected_total_revenue": product_result["projected_total_revenue"],
            "projected_daily_average": product_result["projected_daily_average"],
            "daily_trend_slope": product_result["daily_trend_slope"],
            "trend_direction": product_result["trend_direction"],
            "model_method": product_result["model_method"],
            "historical": product_result["historical"],
            "forecast": product_result["forecast"],
        })

    return {
        "dataset": dataset,
        "horizon_days": horizon,
        **overall,
        "top_product_forecasts": top_product_forecasts,
    }


def retrieve_rag_context(
    dataset_id: int | None,
    start_date: date | None,
    end_date: date | None,
    intents: list[str],
    forecast_horizon: int = 7,
    trend_granularity: str = "daily",
) -> dict:
    """Retrieve only the database slices required by the RAG router in one read-only snapshot."""
    with connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        dataset = _resolve_dataset(connection, dataset_id)
        if dataset is None:
            return {"dataset": None, "start_date": start_date, "end_date": end_date}

        params = {"dataset_id": dataset["id"], "start_date": start_date, "end_date": end_date}
        has_cat = _has_product_category(connection)
        context: dict = {"dataset": dataset, "start_date": start_date, "end_date": end_date}

        if "summary" in intents:
            metrics = connection.execute(
                (SQL_DIR / "analytics_summary.sql").read_text(), params
            ).fetchone()
            bounds = connection.execute(
                "SELECT MIN(sale_date) AS min_date, MAX(sale_date) AS max_date FROM sales WHERE dataset_id = %s",
                (dataset["id"],),
            ).fetchone()
            context["summary"] = {**metrics, "min_date": bounds["min_date"], "max_date": bounds["max_date"]}

        if "top_products" in intents:
            top_params = {**params, "limit": 5}
            if has_cat:
                context["top_products"] = connection.execute(
                    (SQL_DIR / "analytics_top_products.sql").read_text(), top_params
                ).fetchall()
            else:
                context["top_products"] = connection.execute("""
                    SELECT p.id AS product_id, p.sku, p.name AS product, 'Uncategorized' AS category,
                           COUNT(*) AS orders, SUM(s.quantity) AS units, SUM(s.revenue) AS revenue
                    FROM sales s JOIN products p ON p.id = s.product_id
                    WHERE s.dataset_id = %(dataset_id)s
                      AND (%(start_date)s::date IS NULL OR s.sale_date >= %(start_date)s::date)
                      AND (%(end_date)s::date IS NULL OR s.sale_date <= %(end_date)s::date)
                    GROUP BY p.id, p.sku, p.name
                    ORDER BY revenue DESC, p.id ASC
                    LIMIT %(limit)s
                """, top_params).fetchall()

        if "category_breakdown" in intents:
            if has_cat:
                context["category_breakdown"] = connection.execute(
                    (SQL_DIR / "analytics_category_breakdown.sql").read_text(), params
                ).fetchall()
            else:
                context["category_breakdown"] = connection.execute("""
                    SELECT 'Uncategorized' AS category, COUNT(*) AS orders,
                           SUM(s.quantity) AS units, SUM(s.revenue) AS revenue,
                           CASE WHEN SUM(s.revenue) = 0 THEN 0.0 ELSE 100.0 END AS revenue_share_pct
                    FROM sales s
                    WHERE s.dataset_id = %(dataset_id)s
                      AND (%(start_date)s::date IS NULL OR s.sale_date >= %(start_date)s::date)
                      AND (%(end_date)s::date IS NULL OR s.sale_date <= %(end_date)s::date)
                    HAVING COUNT(*) > 0
                """, params).fetchall()

        if "revenue_trend" in intents:
            sql_file = ("analytics_revenue_trend_monthly.sql"
                        if trend_granularity == "monthly" else "analytics_revenue_trend_daily.sql")
            points = connection.execute((SQL_DIR / sql_file).read_text(), params).fetchall()
            context["revenue_trend"] = {"granularity": trend_granularity, "points": points}

        if "forecast" in intents:
            fc_params = {"dataset_id": dataset["id"]}
            daily_rows = connection.execute(
                (SQL_DIR / "forecast_daily_revenue.sql").read_text(), fc_params
            ).fetchall()
            if not daily_rows:
                empty = build_forecast([], forecast_horizon)
                context["forecast"] = {"horizon_days": forecast_horizon, **empty, "top_product_forecasts": []}
            else:
                if has_cat:
                    product_rows = connection.execute(
                        (SQL_DIR / "forecast_top_products_daily.sql").read_text(), fc_params
                    ).fetchall()
                else:
                    product_rows = connection.execute("""
                        WITH ranked AS (
                            SELECT p.id AS product_id, p.sku, p.name AS product,
                                   'Uncategorized' AS category, SUM(s.revenue) AS total_revenue
                            FROM sales s JOIN products p ON p.id = s.product_id
                            WHERE s.dataset_id = %(dataset_id)s
                            GROUP BY p.id, p.sku, p.name
                            ORDER BY total_revenue DESC, p.id ASC
                            LIMIT 3
                        )
                        SELECT r.product_id, r.sku, r.product, r.category, r.total_revenue,
                               s.sale_date, COUNT(*) AS orders, SUM(s.quantity) AS units,
                               SUM(s.revenue) AS revenue
                        FROM ranked r
                        JOIN sales s ON s.product_id = r.product_id AND s.dataset_id = %(dataset_id)s
                        GROUP BY r.product_id, r.sku, r.product, r.category, r.total_revenue, s.sale_date
                        ORDER BY r.total_revenue DESC, r.product_id ASC, s.sale_date ASC
                    """, fc_params).fetchall()
                window_start = daily_rows[0]["sale_date"]
                window_end = daily_rows[-1]["sale_date"]
                overall = build_forecast(daily_rows, forecast_horizon, window_start, window_end)
                grouped: dict[int, dict] = {}
                for row in product_rows:
                    pid = row["product_id"]
                    if pid not in grouped:
                        grouped[pid] = {"product": row["product"], "rows": []}
                    grouped[pid]["rows"].append(row)
                top_prods = []
                for item in grouped.values():
                    res = build_forecast(item["rows"], forecast_horizon, window_start, window_end)
                    top_prods.append({
                        "product": item["product"],
                        "projected_total_revenue": res["projected_total_revenue"],
                        "trend_direction": res["trend_direction"],
                    })
                context["forecast"] = {
                    "horizon_days": forecast_horizon,
                    **overall,
                    "top_product_forecasts": top_prods,
                }

    return context
