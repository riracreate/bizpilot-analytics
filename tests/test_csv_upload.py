"""Validation and multipart API tests do not require a running database."""

import asyncio
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest
from httpx import ASGITransport, AsyncClient

from server import main
from server.csv_import import MAX_BYTES, parse_csv

EXAMPLE = (Path(__file__).resolve().parents[1] / "web/public/sales-example.csv").read_bytes()


def upload(content=EXAMPLE, *, filename="sales.csv", preview=False, currency="USD", path="/api/upload/csv"):
    async def send():
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as client:
            return await client.post(path, params={"preview": str(preview).lower()},
                                     data={"currency": currency}, files={"file": (filename, content, "text/csv")})
    return asyncio.run(send())


def test_preview_cleans_rows_without_touching_database(monkeypatch):
    def unexpected(*_args):
        pytest.fail("Preview must never write to the database")
    monkeypatch.setattr(main, "import_csv", unexpected)
    response = upload(preview=True)
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "preview" and body["rows_inserted"] == 0
    assert body["dataset_id"] is None and body["valid_rows"] == 6
    assert len(body["preview"]) == 5
    assert body["preview"][0]["sale_date"] == "2026-02-01"
    assert body["preview"][1]["unit_price"] is None
    assert body["preview"][1]["revenue"] == "10.00"
    assert response.headers["cache-control"] == "no-store"


def test_trimming_bom_quoted_names_and_blank_lines():
    parsed = parse_csv(b'\xef\xbb\xbf Date , Product , Quantity , Unit Price ,currency,extra\r\n'
                       b'2026/02/01,"  Notebook,  blue  ", 3 , 0.10 , usd,ignored\r\n\r\n',
                       "C:\\uploads\\SALES.CSV", " usd ")
    assert parsed.error_count == 0
    assert parsed.filename == "SALES.CSV" and parsed.currency == "USD"
    assert parsed.rows[0].product == "Notebook, blue"
    assert parsed.rows[0].revenue == Decimal("0.30")
    assert parsed.rows[0].unit_price == Decimal("0.10")
    assert parsed.skipped_blank_rows == 1 and parsed.warnings


@pytest.mark.parametrize("content,field", [
    (b"", "header"),
    (b"date,product,quantity,revenue\n", "file"),
    (b"date,quantity,revenue\n2026-01-01,1,1\n", "header"),
    (b"date,product,quantity\n2026-01-01,Test,1\n", "header"),
    (b"date,sale_date,product,quantity,revenue\n", "header"),
    (b"date,product,quantity,revenue\n2026-01-01,,1,1\n", "product"),
    (b"date,product,quantity,revenue\n,Test,1,1\n", "sale_date"),
    (b"date,product,quantity,revenue\n2026-02-30,Test,1,1\n", "sale_date"),
    (b"date,product,quantity,revenue\n01/02/2026,Test,1,1\n", "sale_date"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,0,1\n", "quantity"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,-1,1\n", "quantity"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,1.5,1\n", "quantity"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,2147483648,1\n", "quantity"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,1,NaN\n", "revenue"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,1,Infinity\n", "revenue"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,1,-1\n", "revenue"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,1,1.001\n", "revenue"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,1,\n", "revenue"),
    (b"date,product,quantity,revenue,unit_price\n2026-01-01,Test,3,10,3.33\n", "revenue"),
    (b"date,product,quantity,unit_price\n2026-01-01,Test,1,10000000000\n", "unit_price"),
    (b"date,product,quantity,revenue,currency\n2026-01-01,Test,1,1,EUR\n", "currency"),
    (b"date,product,quantity,revenue,sku\n2026-01-01,Test,1,1,\n", "sku"),
    (b"date,product,quantity,revenue\n2026-01-01,Test,1,1,unexpected\n", "row"),
    (b'date,product,quantity,revenue\n2026-01-01,"Unclosed,1,1\n', "file"),
    (b"\xff", "file"),
    (b"date,product,quantity,revenue\n2026-01-01,Te\x00st,1,1\n", "file"),
])
def test_invalid_csv_is_rejected_without_insert(monkeypatch, content, field):
    def unexpected(*_args):
        pytest.fail("Invalid input must not reach database insertion")
    monkeypatch.setattr(main, "import_csv", unexpected)
    response = upload(content)
    assert response.status_code == 422
    body = response.json()
    assert body["rows_inserted"] == 0 and body["dataset_id"] is None
    assert body["errors"][0]["column"] == field


def test_file_and_row_limits_and_capped_errors():
    assert upload(filename="sales.xlsx").status_code == 422
    assert upload(currency="US").status_code == 422
    assert upload(b"x" * (MAX_BYTES + 1)).status_code == 413
    header = b"date,product,quantity,revenue\n"
    invalid = parse_csv(header + b"2026-01-01,,1,1\n" * 60, "sales.csv", "USD")
    assert invalid.error_count == 60 and len(invalid.errors) == 50
    too_many = parse_csv(header + b"2026-01-01,Test,1,1\n" * 10001, "sales.csv", "USD")
    assert too_many.error_count == 1 and "10,000" in too_many.errors[0]["message"]


def test_same_sku_cannot_name_different_products():
    parsed = parse_csv(b"date,product,quantity,revenue,sku\n2026-01-01,One,1,1,A\n"
                       b"2026-01-02,Two,1,1,A\n", "sales.csv", "USD")
    assert parsed.errors[0]["row"] == 3 and parsed.errors[0]["column"] == "sku"


def test_error_reports_physical_line_after_multiline_field():
    parsed = parse_csv(b'date,product,quantity,revenue\n2026-01-01,"Blue\nNotebook",1,1\n'
                       b'2026-01-02,Test,0,1\n', "sales.csv", "USD")
    assert parsed.rows[0].product == "Blue Notebook"
    assert parsed.errors[0]["row"] == 4


@pytest.mark.parametrize("path", ["/upload/csv", "/api/upload/csv"])
def test_import_contract_and_route_alias(monkeypatch, path):
    def insert(parsed):
        assert len(parsed.rows) == 6 and parsed.error_count == 0
        return {"status": "imported", "rows_inserted": 6, "dataset_id": 4}
    monkeypatch.setattr(main, "import_csv", insert)
    response = upload(path=path)
    assert response.status_code == 201
    assert response.json()["dataset_id"] == 4 and response.json()["rows_inserted"] == 6


def test_database_failure_is_sanitized(monkeypatch):
    def fail(_parsed):
        raise psycopg.OperationalError("private-password-and-row-data")
    monkeypatch.setattr(main, "import_csv", fail)
    response = upload()
    assert response.status_code == 503
    assert "private" not in response.text
