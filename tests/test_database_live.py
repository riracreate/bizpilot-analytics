"""Real SQL tests use a unique, temporary schema; the user's tables are untouched."""

import os
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from uuid import uuid4

import psycopg
import pytest
from psycopg import sql

from server import database
from test_sales_api import request
from test_csv_upload import EXAMPLE, upload
from server.csv_import import parse_csv

pytestmark = pytest.mark.skipif(os.getenv("LIVE_DB") != "1", reason="Start the database and set LIVE_DB=1")


@pytest.fixture
def isolated_database(monkeypatch):
    original_connect = database.connect
    schema = "bizpilot_test_" + uuid4().hex
    with original_connect() as connection:
        connection.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))

    def connect():
        connection = original_connect()
        connection.execute(sql.SQL("SET LOCAL search_path TO {}").format(sql.Identifier(schema)))
        return connection

    monkeypatch.setattr(database, "connect", connect)
    try:
        yield
    finally:
        with original_connect() as connection:
            connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


def test_fresh_schema_and_empty_database(isolated_database):
    status = request("/api/database")
    assert status.status_code == 200
    assert status.json()["schema_ready"] is False
    assert status.json()["counts"] is None
    assert request("/api/sales").status_code == 409
    with database.connect() as connection:
        database.initialize_schema(connection)
    report = request("/api/sales").json()
    assert report["dataset"] is None
    assert report["sales"] == []
    assert report["totals"] == {"sale_count": 0, "units": 0, "revenue": "0.00"}
    assert report["daily_trend"] == report["top_products"] == report["revenue_by_product"] == []


def test_seed_repeat_and_sql_summaries(isolated_database):
    first = request("/api/database/seed", "POST")
    assert first.status_code == 200
    again = request("/api/database/seed", "POST")
    assert again.json() == first.json()
    assert request("/api/database").json()["counts"] == {
        "users": 1, "datasets": 1, "products": 3, "sales": 9
    }
    response = request("/api/sales")
    assert response.status_code == 200
    report = response.json()
    assert report["totals"] == {"sale_count": 9, "units": 23, "revenue": "401.00"}
    assert [(p["product"], p["revenue"]) for p in report["revenue_by_product"]] == [
        ("Canvas bag", "150.00"), ("Travel mug", "126.00"), ("Notebook", "125.00")
    ]
    assert report["top_products"] == report["revenue_by_product"]
    assert [(d["sale_date"], d["revenue"]) for d in report["daily_trend"]] == [
        ("2026-01-01", "73.50"), ("2026-01-02", "50.00"), ("2026-01-03", "122.00"),
        ("2026-01-04", "80.50"), ("2026-01-05", "75.00")
    ]
    assert report["sales"][0]["sale_date"] == "2026-01-05"
    page = request("/api/sales?limit=2&offset=2").json()
    assert page["sales"] == report["sales"][2:4]
    assert page["totals"] == report["totals"]
    assert request("/api/sales?offset=99").json()["sales"] == []
    assert request("/api/sales?dataset_id=999999").status_code == 404


def test_concurrent_seed_is_idempotent(isolated_database):
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: database.seed_database(), range(2)))
    assert results[0] == results[1]
    assert database.inspect_database()["counts"]["sales"] == 9


def test_seed_rolls_back_schema_and_data_on_failure(isolated_database, tmp_path, monkeypatch):
    for name in ("schema.sql", "phase3_csv.sql", "phase4_analytics.sql"):
        (tmp_path / name).write_text((database.SQL_DIR / name).read_text())
    (tmp_path / "seed.sql").write_text((database.SQL_DIR / "seed.sql").read_text() + "\nSELECT 1 / 0;")
    monkeypatch.setattr(database, "SQL_DIR", tmp_path)
    assert request("/api/database/seed", "POST").status_code == 503
    assert database.inspect_database()["missing_tables"] == list(database.TABLES)


def test_dataset_scope_and_seed_preserves_existing_data(isolated_database):
    sample = database.seed_database()["dataset"]
    with database.connect() as connection:
        owner = connection.execute("SELECT id FROM users").fetchone()["id"]
        product = connection.execute("SELECT id FROM products ORDER BY id LIMIT 1").fetchone()["id"]
        second = connection.execute("""
            INSERT INTO datasets (user_id, source_key, name, currency)
            VALUES (%s, 'another-source', 'Another dataset', 'EUR') RETURNING id
        """, (owner,)).fetchone()["id"]
        connection.execute("""
            INSERT INTO sales (user_id, dataset_id, product_id, source_row, sale_date, quantity, unit_price)
            VALUES (%s, %s, %s, 1, '2026-02-01', 3, 0.10)
        """, (owner, second, product))
    database.seed_database()
    report = database.fetch_sales(second, 20, 0)
    assert report["dataset"]["currency"] == "EUR"
    assert report["totals"]["revenue"] == Decimal("0.30")
    assert report["totals"]["sale_count"] == 1
    assert report["revenue_by_product"][0]["revenue"] == Decimal("0.30")
    assert len(report["daily_trend"]) == 1
    assert database.fetch_sales(sample["id"], 20, 0)["totals"]["revenue"] == Decimal("401.00")


def test_constraints_protect_sales(isolated_database):
    database.seed_database()
    with database.connect() as connection:
        sale = connection.execute("SELECT * FROM sales ORDER BY id LIMIT 1").fetchone()
        other_owner = connection.execute("""
            INSERT INTO users (local_key, display_name) VALUES ('other', 'Other') RETURNING id
        """).fetchone()["id"]
        other_product = connection.execute("""
            INSERT INTO products (user_id, sku, name) VALUES (%s, 'OTHER', 'Other') RETURNING id
        """, (other_owner,)).fetchone()["id"]
    cases = [
        ({"quantity": 0}, psycopg.errors.CheckViolation),
        ({"quantity": -1}, psycopg.errors.CheckViolation),
        ({"unit_price": Decimal("-0.01")}, psycopg.errors.CheckViolation),
        ({"unit_price": Decimal("NaN")}, psycopg.errors.CheckViolation),
        ({"source_row": sale["source_row"]}, psycopg.errors.UniqueViolation),
        ({"product_id": other_product}, psycopg.errors.ForeignKeyViolation),
        ({"user_id": other_owner}, psycopg.errors.ForeignKeyViolation),
        ({"product_id": 999999}, psycopg.errors.ForeignKeyViolation),
    ]
    for change, error in cases:
        values = {**sale, "source_row": 100, **change}
        with pytest.raises(error), database.connect() as connection:
            connection.execute("""
                INSERT INTO sales (user_id, dataset_id, product_id, source_row, sale_date, quantity, unit_price)
                VALUES (%(user_id)s, %(dataset_id)s, %(product_id)s, %(source_row)s,
                        %(sale_date)s, %(quantity)s, %(unit_price)s)
            """, values)


def test_csv_import_metadata_exact_revenue_and_duplicate_retry(isolated_database):
    preview = upload(preview=True)
    assert preview.status_code == 200
    assert database.inspect_database()["schema_ready"] is False
    response = upload()
    assert response.status_code == 201
    report = response.json()
    dataset_id = report["dataset_id"]
    assert report["rows_inserted"] == 6 and report["errors"] == []
    sales = database.fetch_sales(dataset_id, 20, 0)
    assert sales["totals"] == {"sale_count": 6, "units": 11, "revenue": Decimal("147.35")}
    assert all(row["unit_price"] is None for row in sales["sales"])
    assert any(row["quantity"] == 3 and row["revenue"] == Decimal("10.00") for row in sales["sales"])
    with database.connect() as connection:
        metadata = connection.execute("SELECT * FROM datasets WHERE id = %s", (dataset_id,)).fetchone()
    assert metadata["source_type"] == "csv" and metadata["row_count"] == 6
    assert metadata["original_filename"] == "sales.csv" and metadata["file_size"] == len(EXAMPLE)
    retry = upload(filename="renamed.csv")
    assert retry.status_code == 200 and retry.json()["status"] == "already_imported"
    assert retry.json()["dataset_id"] == dataset_id and retry.json()["rows_inserted"] == 0
    assert database.inspect_database()["counts"] == {"users": 1, "datasets": 1, "products": 3, "sales": 6}
    # Same source currency is part of import identity; different currencies stay separate.
    assert upload(currency="EUR").json()["dataset_id"] != dataset_id


def test_csv_products_are_reused_and_conflicts_roll_back(isolated_database):
    first = b"date,product,quantity,unit_price,sku\n2026-01-01,Widget,3,0.10,W1\n"
    assert upload(first).status_code == 201
    assert upload(first.replace(b"2026-01-01", b"2026-01-02")).status_code == 201
    counts = database.inspect_database()["counts"]
    assert counts["products"] == 1 and counts["sales"] == 2
    conflict = upload(first.replace(b"Widget", b"Different"))
    assert conflict.status_code == 422 and conflict.json()["errors"][0]["column"] == "sku"
    assert database.inspect_database()["counts"] == counts
    assert request("/api/sales").json()["totals"]["revenue"] == "0.30"


def test_csv_import_rolls_back_after_bulk_insert_failure(isolated_database, tmp_path, monkeypatch):
    database.seed_database()
    before = database.inspect_database()["counts"]
    for name in ("schema.sql", "phase3_csv.sql", "phase4_analytics.sql", "import_products.sql"):
        (tmp_path / name).write_text((database.SQL_DIR / name).read_text())
    (tmp_path / "import_sales.sql").write_text("SELECT 1 / 0;")
    monkeypatch.setattr(database, "SQL_DIR", tmp_path)
    assert upload().status_code == 503
    assert database.inspect_database()["counts"] == before


def test_csv_concurrent_retries_insert_only_once(isolated_database):
    parsed = parse_csv(EXAMPLE, "sales.csv", "USD")
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: database.import_csv(parsed), range(2)))
    assert sorted(result["rows_inserted"] for result in results) == [0, 6]
    assert results[0]["dataset_id"] == results[1]["dataset_id"]
    assert database.inspect_database()["counts"]["sales"] == 6


def test_phase2_upgrade_preserves_sales_and_owner(isolated_database):
    # Recreate the old version exactly, then run the current migration twice.
    with database.connect() as connection:
        connection.execute((database.SQL_DIR / "schema.sql").read_text())
        old_seed = (database.SQL_DIR / "seed.sql").read_text().replace("local-owner", "demo-owner")
        connection.execute(old_seed)
        before = connection.execute("SELECT id, user_id, revenue FROM sales ORDER BY id").fetchall()
    with database.connect() as connection:
        database.initialize_schema(connection)
    with database.connect() as connection:
        database.initialize_schema(connection)
        after = connection.execute("SELECT id, user_id, revenue FROM sales ORDER BY id").fetchall()
        owner = connection.execute("SELECT local_key FROM users").fetchone()["local_key"]
    assert before == after and owner == "local-owner"
    assert upload().status_code == 201
    assert database.inspect_database()["counts"]["users"] == 1


def test_csv_database_constraints_on_amounts(isolated_database):
    database.seed_database()
    with database.connect() as connection:
        sale = connection.execute("SELECT * FROM sales LIMIT 1").fetchone()
    for price, revenue in [(None, None), (None, Decimal("-1")), (Decimal("1"), Decimal("999"))]:
        with pytest.raises(psycopg.IntegrityError), database.connect() as connection:
            connection.execute("""
                INSERT INTO sales (user_id, dataset_id, product_id, source_row, sale_date,
                                   quantity, unit_price, reported_revenue)
                VALUES (%s, %s, %s, 100, '2026-01-01', 3, %s, %s)
            """, (sale["user_id"], sale["dataset_id"], sale["product_id"], price, revenue))


def test_analytics_empty_and_seeded_sql_endpoints(isolated_database):
    for path in ("/analytics/summary", "/analytics/revenue-trend",
                 "/analytics/top-products", "/analytics/category-breakdown"):
        assert request(path).status_code == 409

    with database.connect() as connection:
        database.initialize_schema(connection)
    empty = request("/analytics/summary").json()
    assert empty["dataset"] is None
    assert empty["total_revenue"] == "0.00" and empty["total_orders"] == 0
    assert empty["average_order_value"] == "0.00"
    assert request("/analytics/revenue-trend").json()["points"] == []
    assert request("/analytics/top-products").json()["products"] == []
    assert request("/analytics/category-breakdown").json()["categories"] == []

    database.seed_database()
    summary = request("/analytics/summary").json()
    assert summary["total_revenue"] == "401.00"
    assert summary["total_orders"] == 9
    assert summary["total_units"] == 23
    assert summary["average_order_value"] == "44.56"
    assert (summary["min_date"], summary["max_date"]) == ("2026-01-01", "2026-01-05")

    daily = request("/analytics/revenue-trend?granularity=daily").json()
    assert [(p["period"], p["revenue"]) for p in daily["points"]] == [
        ("2026-01-01", "73.50"), ("2026-01-02", "50.00"), ("2026-01-03", "122.00"),
        ("2026-01-04", "80.50"), ("2026-01-05", "75.00"),
    ]
    monthly = request("/analytics/revenue-trend?granularity=monthly").json()
    assert monthly["points"] == [{"period": "2026-01", "revenue": "401.00", "orders": 9, "units": 23}]

    top = request("/analytics/top-products").json()
    assert [(p["product"], p["category"], p["revenue"]) for p in top["products"]] == [
        ("Canvas bag", "Accessories", "150.00"),
        ("Travel mug", "Drinkware", "126.00"),
        ("Notebook", "Stationery", "125.00"),
    ]
    cats = request("/analytics/category-breakdown").json()
    assert [(c["category"], c["revenue"], c["revenue_share_pct"]) for c in cats["categories"]] == [
        ("Accessories", "150.00", "37.4"),
        ("Drinkware", "126.00", "31.4"),
        ("Stationery", "125.00", "31.2"),
    ]


def test_analytics_date_filters_top5_and_monthly_csv_upload(isolated_database):
    multi_csv = (
        b"date,product,quantity,revenue,category\n"
        b"2026-01-10,Desk lamp,2,100.00,Lighting\n"
        b"2026-01-15,Floor lamp,1,200.00,Lighting\n"
        b"2026-02-05,Espresso mug,4,80.00,Drinkware\n"
        b"2026-02-12,Canvas tote,3,90.00,Accessories\n"
        b"2026-03-01,Notebook,5,50.00,Stationery\n"
        b"2026-03-14,Sticky notes,2,10.00,Stationery\n"
    )
    imported = upload(multi_csv, filename="q1.csv")
    assert imported.status_code == 201
    dataset_id = imported.json()["dataset_id"]

    # Top products defaults to top 5 (excluding Sticky notes at 10.00).
    top5 = request(f"/analytics/top-products?dataset_id={dataset_id}").json()
    assert len(top5["products"]) == 5
    assert [p["product"] for p in top5["products"]] == [
        "Floor lamp", "Desk lamp", "Canvas tote", "Espresso mug", "Notebook"
    ]

    # Monthly trend spans all three months.
    monthly = request(f"/analytics/revenue-trend?dataset_id={dataset_id}&granularity=monthly").json()
    assert [(p["period"], p["revenue"], p["orders"]) for p in monthly["points"]] == [
        ("2026-01", "300.00", 2), ("2026-02", "170.00", 2), ("2026-03", "60.00", 2),
    ]

    # Category breakdown groups multiple products sharing a category (Lighting = 300.00).
    cats = request(f"/analytics/category-breakdown?dataset_id={dataset_id}").json()
    assert [(c["category"], c["revenue"]) for c in cats["categories"]] == [
        ("Lighting", "300.00"), ("Accessories", "90.00"),
        ("Drinkware", "80.00"), ("Stationery", "60.00"),
    ]

    # Date filter scopes every endpoint consistently.
    window = f"dataset_id={dataset_id}&start_date=2026-02-01&end_date=2026-02-28"
    filtered_summary = request(f"/analytics/summary?{window}").json()
    assert filtered_summary["total_revenue"] == "170.00"
    assert filtered_summary["total_orders"] == 2
    assert filtered_summary["average_order_value"] == "85.00"
    assert (filtered_summary["min_date"], filtered_summary["max_date"]) == ("2026-01-10", "2026-03-14")
    assert len(request(f"/analytics/revenue-trend?{window}").json()["points"]) == 2
    assert [p["product"] for p in request(f"/analytics/top-products?{window}").json()["products"]] == [
        "Canvas tote", "Espresso mug"
    ]
    assert [(c["category"], c["revenue"]) for c in request(f"/analytics/category-breakdown?{window}").json()["categories"]] == [
        ("Accessories", "90.00"), ("Drinkware", "80.00"),
    ]

    # Non-overlapping date range returns 0.00 AOV safely (no divide-by-zero).
    empty_window = request(f"/analytics/summary?dataset_id={dataset_id}&start_date=2025-01-01&end_date=2025-01-31").json()
    assert empty_window["total_orders"] == 0 and empty_window["average_order_value"] == "0.00"


def test_analytics_reads_unmigrated_phase3_db_and_updates_after_csv_upload(isolated_database):
    # Simulate an existing Phase 3 database (no products.category column yet).
    with database.connect() as connection:
        connection.execute((database.SQL_DIR / "schema.sql").read_text())
        connection.execute((database.SQL_DIR / "phase3_csv.sql").read_text())
        connection.execute((database.SQL_DIR / "seed.sql").read_text())

    # Read-only analytics queries succeed cleanly even before Phase 4 migration runs.
    cats_before = request("/analytics/category-breakdown").json()
    assert cats_before["categories"] == [{
        "category": "Uncategorized", "orders": 9, "units": 23,
        "revenue": "401.00", "revenue_share_pct": "100.0",
    }]
    assert request("/analytics/top-products").status_code == 200

    # Uploading the example CSV applies Phase 4 migration and populates real categories.
    csv_result = upload()
    assert csv_result.status_code == 201
    new_id = csv_result.json()["dataset_id"]
    summary = request(f"/analytics/summary?dataset_id={new_id}").json()
    assert summary["total_revenue"] == "147.35"
    assert summary["total_orders"] == 6
    assert summary["average_order_value"] == "24.56"
    cats_after = request(f"/analytics/category-breakdown?dataset_id={new_id}").json()
    assert [(c["category"], c["revenue"]) for c in cats_after["categories"]] == [
        ("Lighting", "74.85"), ("Accessories", "55.50"), ("Stationery", "17.00"),
    ]


def test_forecast_empty_seeded_and_horizons(isolated_database):
    assert request("/forecast/sales").status_code == 409

    with database.connect() as connection:
        database.initialize_schema(connection)
    empty = request("/forecast/sales").json()
    assert empty["dataset"] is None
    assert empty["model_method"] == "insufficient_data"
    assert empty["historical"] == [] and empty["forecast"] == []
    assert empty["top_product_forecasts"] == []

    database.seed_database()
    f7 = request("/forecast/sales?horizon=7").json()
    assert f7["horizon_days"] == 7
    assert f7["model_method"] == "damped_linear_regression"
    assert f7["trend_direction"] == "up"
    assert len(f7["historical"]) == 5
    assert len(f7["forecast"]) == 7
    assert f7["forecast"][0]["date"] == "2026-01-06"
    assert f7["forecast"][-1]["date"] == "2026-01-12"
    assert [p["product"] for p in f7["top_product_forecasts"]] == ["Canvas bag", "Travel mug", "Notebook"]
    for point in f7["forecast"]:
        assert Decimal("0.00") <= Decimal(point["lower_bound"]) <= Decimal(point["predicted_revenue"]) <= Decimal(point["upper_bound"])

    f30 = request("/api/forecast/sales?horizon=30").json()
    assert f30["horizon_days"] == 30
    assert len(f30["forecast"]) == 30
    assert f30["forecast"][-1]["date"] == "2026-02-04"
    assert all(len(prod["forecast"]) == 30 for prod in f30["top_product_forecasts"])
    # Short-history shrinkage keeps individual product projections coherent with total store revenue.
    overall_30 = Decimal(f30["projected_total_revenue"])
    assert all(Decimal(prod["projected_total_revenue"]) <= overall_30 for prod in f30["top_product_forecasts"])


def test_forecast_updates_on_csv_upload_and_caps_top3_products(isolated_database):
    csv_bytes = (
        b"date,product,quantity,revenue,category\n"
        b"2026-04-01,Alpha Lamp,2,200.00,Lighting\n"
        b"2026-04-02,Beta Mug,3,150.00,Drinkware\n"
        b"2026-04-03,Gamma Bag,2,120.00,Accessories\n"
        b"2026-04-04,Delta Pen,5,25.00,Stationery\n"
        b"2026-04-05,Alpha Lamp,3,300.00,Lighting\n"
    )
    uploaded = upload(csv_bytes, filename="april.csv")
    assert uploaded.status_code == 201
    dataset_id = uploaded.json()["dataset_id"]

    forecast = request(f"/forecast/sales?dataset_id={dataset_id}&horizon=7").json()
    assert forecast["dataset"]["id"] == dataset_id
    assert len(forecast["historical"]) == 5
    assert forecast["forecast"][0]["date"] == "2026-04-06"
    # Only top 3 products by revenue are forecasted (Delta Pen excluded).
    assert [p["product"] for p in forecast["top_product_forecasts"]] == [
        "Alpha Lamp", "Beta Mug", "Gamma Bag"
    ]
    assert forecast["top_product_forecasts"][0]["category"] == "Lighting"


def test_ai_chat_rag_retrieval_grounded_on_live_sql(isolated_database, monkeypatch):
    from test_ai_chat_api import post_chat

    # Force deterministic local grounded mode so live SQL tests never make network calls.
    monkeypatch.setenv("BIZPILOT_LLM_PROVIDER", "grounded_fallback")

    assert post_chat({"question": "What is my revenue?"}).status_code == 409

    with database.connect() as connection:
        database.initialize_schema(connection)
    empty = post_chat({"question": "What is my revenue?"})
    assert empty.status_code == 200
    assert empty.json()["dataset"] is None and empty.json()["sources"] == []

    database.seed_database()

    # 1. Focused revenue question retrieves summary KPIs only.
    rev = post_chat({"question": "What is my total revenue and average order value?"}).json()
    assert rev["intents"] == ["summary"]
    assert "USD 401.00" in rev["answer"] and "USD 44.56" in rev["answer"]
    assert [s["key"] for s in rev["sources"]] == ["summary"]

    # 2. Top products + category question cites exact SQL figures.
    prod = post_chat({"question": "What are my top products and category share?"}).json()
    assert set(prod["intents"]) == {"summary", "top_products", "category_breakdown"}
    assert "Canvas bag" in prod["answer"] and "Accessories" in prod["answer"] and "37.4%" in prod["answer"]

    # 3. 30-day forecast question retrieves forecast context and cites predicted revenue.
    fc = post_chat({"question": "What is my 30-day sales forecast?"}).json()
    assert "forecast" in fc["intents"]
    assert any(s["key"] == "forecast" and "30-Day" in s["title"] for s in fc["sources"])
    assert "30-day sales forecast" in fc["answer"]

    # 4. Newly uploaded CSV data is immediately queryable via RAG.
    csv_id = upload().json()["dataset_id"]
    csv_chat = post_chat({
        "question": "Summarize my top products and total revenue",
        "dataset_id": csv_id,
    }).json()
    assert csv_chat["dataset"]["id"] == csv_id
    assert "USD 147.35" in csv_chat["answer"] and "Desk lamp" in csv_chat["answer"]
