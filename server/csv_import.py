"""CSV validation is shared by preview and import. It never writes to the database."""

import csv
import hashlib
import io
import re
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
from decimal import Decimal

MAX_BYTES = 5 * 1024 * 1024
MAX_ROWS = 10_000
MAX_ERRORS = 50
NAME_SKU_PREFIX = "csv-name:"
MONEY = re.compile(r"[0-9]+(?:\.[0-9]{1,2})?\Z")
HEADERS = {"date": "sale_date", "sale_date": "sale_date", "product": "product",
           "quantity": "quantity", "revenue": "revenue", "unit_price": "unit_price",
           "sku": "sku", "currency": "currency", "category": "category"}


@dataclass
class CleanSale:
    source_row: int
    sale_date: date
    product: str
    sku: str
    quantity: int
    unit_price: Decimal | None
    reported_revenue: Decimal | None
    category: str = "Uncategorized"

    @property
    def revenue(self):
        return self.reported_revenue if self.reported_revenue is not None else self.quantity * self.unit_price

    def json_row(self):
        # Decimal/date strings pass losslessly through JSON into PostgreSQL NUMERIC/DATE.
        return {key: str(value) if isinstance(value, (Decimal, date)) else value
                for key, value in asdict(self).items()}


@dataclass
class ParsedCSV:
    filename: str
    currency: str
    file_size: int
    source_key: str
    rows: list[CleanSale] = field(default_factory=list)
    errors: list[dict] = field(default_factory=list)
    error_count: int = 0
    rows_read: int = 0
    skipped_blank_rows: int = 0
    warnings: list[str] = field(default_factory=list)

    def error(self, row, column, message):
        self.error_count += 1
        if len(self.errors) < MAX_ERRORS:
            self.errors.append({"row": row, "column": column, "message": message})

    def summary(self):
        return {"status": "invalid" if self.error_count else "preview", "dataset_id": None,
                "rows_inserted": 0, "rows_read": self.rows_read, "valid_rows": len(self.rows),
                "skipped_blank_rows": self.skipped_blank_rows, "filename": self.filename,
                "currency": self.currency, "errors": self.errors, "error_count": self.error_count,
                "warnings": self.warnings,
                "preview": [{**row.json_row(), "revenue": str(row.revenue)} for row in self.rows[:5]]}


def parse_money(value: str, column: str) -> Decimal | None:
    if not value:
        return None
    max_digits = 10 if column == "unit_price" else 22
    if not MONEY.fullmatch(value) or len(value.split(".")[0]) > max_digits:
        raise ValueError(f"{column} must be a non-negative decimal with at most two decimal places and {max_digits} whole-number digits.")
    return Decimal(value).quantize(Decimal("0.01"))


def parse_csv(content: bytes, filename: str, currency: str) -> ParsedCSV:
    # Keep only a display filename. Uploaded paths are never used for filesystem writes.
    filename = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    currency = currency.strip().upper()
    parsed = ParsedCSV(filename, currency, len(content),
                       f"csv-v1:{currency}:{hashlib.sha256(content).hexdigest()}")
    if len(content) > MAX_BYTES:
        parsed.error(None, "file", "The CSV must be no larger than 5 MiB.")
    if not filename.lower().endswith(".csv") or len(filename) > 255 or len(filename) <= 4:
        parsed.error(None, "file", "Choose a .csv filename of at most 255 characters.")
    if not re.fullmatch(r"[A-Z]{3}", currency):
        parsed.error(None, "currency", "Choose a three-letter currency code, such as USD.")
    if parsed.error_count:
        return parsed
    try:
        text = content.decode("utf-8-sig")  # Excel's UTF-8 byte-order mark is harmless.
    except UnicodeDecodeError:
        parsed.error(None, "file", "Save the CSV as UTF-8 text and try again.")
        return parsed
    if "\x00" in text:
        parsed.error(None, "file", "The file contains invalid null characters; use a UTF-8 CSV.")
        return parsed

    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    try:
        header = next(reader, [])
        names = [name.strip().lower().replace(" ", "_") for name in header]
        names = [HEADERS.get(name, name) for name in names]
        if not names or any(not name for name in names) or len(set(names)) != len(names):
            parsed.error(1, "header", "Provide a non-empty header with unique column names (date and sale_date are aliases).")
            return parsed
        required = {"sale_date", "product", "quantity"}
        missing = sorted(required - set(names))
        if missing:
            parsed.error(1, "header", "Missing required columns: " + ", ".join(missing) + ".")
        if not {"revenue", "unit_price"}.intersection(names):
            parsed.error(1, "header", "Include revenue or unit_price (or both).")
        if parsed.error_count:
            return parsed
        if set(names) - set(HEADERS.values()):
            parsed.warnings.append("Extra columns are ignored; only the supported sales fields are imported.")

        products = {}
        while True:
            source_row = reader.line_num + 1
            values = next(reader, None)
            if values is None:
                break
            if not values or not any(value.strip() for value in values):
                parsed.skipped_blank_rows += 1
                continue
            parsed.rows_read += 1
            if parsed.rows_read > MAX_ROWS:
                parsed.error(source_row, "file", "Limit each CSV to 10,000 non-empty sales rows.")
                break
            if len(values) != len(names):
                parsed.error(source_row, "row", "The number of fields must match the header; quote values containing commas.")
                continue
            record = dict(zip(names, (value.strip() for value in values)))
            column = "row"
            try:
                for column in ("sale_date", "product", "quantity"):
                    if not record[column]:
                        raise ValueError(f"{column} is required.")
                column = "sale_date"
                raw_date = record["sale_date"]
                if not re.fullmatch(r"\d{4}([-\/])\d{2}\1\d{2}", raw_date):
                    raise ValueError("Use YYYY-MM-DD or YYYY/MM/DD for dates.")
                try:
                    sale_date = datetime.strptime(raw_date.replace("/", "-"), "%Y-%m-%d").date()
                except ValueError:
                    raise ValueError("Enter a valid calendar date.") from None
                column = "product"
                product = " ".join(record["product"].split())
                if len(product) > 200:
                    raise ValueError("Product names must be at most 200 characters.")
                column = "quantity"
                raw_quantity = record["quantity"]
                if not re.fullmatch(r"[0-9]{1,10}", raw_quantity) or not 1 <= int(raw_quantity) <= 2**31 - 1:
                    raise ValueError("Quantity must be a positive whole number no greater than 2147483647.")
                quantity = int(raw_quantity)
                column = "unit_price"
                unit_price = parse_money(record.get("unit_price", ""), column)
                column = "revenue"
                revenue = parse_money(record.get("revenue", ""), column)
                if revenue is None and unit_price is None:
                    raise ValueError("Revenue or unit_price is required on every sales row.")
                if revenue is not None and unit_price is not None and revenue != quantity * unit_price:
                    raise ValueError("Revenue must equal quantity × unit_price when both amounts are supplied.")
                column = "currency"
                if "currency" in record and record["currency"].upper() != currency:
                    raise ValueError("Every row's currency must match the selected dataset currency.")
                column = "sku"
                if "sku" in record:
                    sku = record["sku"]
                    if not sku or len(sku) > 100 or sku.casefold().startswith(NAME_SKU_PREFIX):
                        raise ValueError("SKU must be 1–100 characters and cannot use the reserved csv-name: prefix.")
                else:
                    # Without SKUs, trimmed case-insensitive product names identify a product.
                    sku = NAME_SKU_PREFIX + product.casefold()
                if sku in products and products[sku] != product.casefold():
                    raise ValueError("The same SKU refers to different product names in this file.")
                products[sku] = product.casefold()
                column = "category"
                raw_category = " ".join(record.get("category", "").split())
                if len(raw_category) > 100:
                    raise ValueError("Category must be at most 100 characters.")
                category = raw_category or "Uncategorized"
                parsed.rows.append(CleanSale(source_row, sale_date, product, sku, quantity, unit_price, revenue, category))
            except ValueError as error:
                parsed.error(source_row, column, str(error))
    except csv.Error:
        parsed.error(reader.line_num or 1, "file", "Malformed CSV or an excessively long field. Check quoting and delimiters.")
    if not parsed.rows_read and not parsed.error_count:
        parsed.error(None, "file", "The CSV has no sales rows.")
    return parsed
