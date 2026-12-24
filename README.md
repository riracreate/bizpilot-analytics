# BizPilot

A single-user, industry-independent web app for exploring business data. Phase 3 adds CSV upload, server-side cleaning and validation, a five-row preview, and atomic imports into the existing PostgreSQL star schema. Business calculations run on the server; React displays the API response.

## How CSV upload works

Choose a sales file, review its cleaned preview, then confirm the import. A dataset groups the imported sales so you can inspect them independently from the sample data.

```mermaid
flowchart LR
    A[Choose CSV] --> B[Validate and clean on server]
    B --> C{Valid file?}
    C -->|No| D[Line-specific errors; no writes]
    C -->|Yes| E[Preview first five rows]
    E --> F[Confirm import]
    F --> G[Revalidate and save one transaction]
    G --> H[Dataset metadata, products, sales]
    H --> I[Select dataset and refresh SQL results]
```

Start with `npm run dev`, open [BizPilot](http://127.0.0.1:5173), and select the **Database** card. Download the fictional example from the upload component, choose that file, leave currency as **USD**, and click **Preview CSV**. You should see five preview rows out of six validated rows. Nothing has been inserted yet. Click **Confirm import**: the card automatically selects the new dataset and shows **6 sales, 11 units, USD 147.35 revenue**.

Import the exact same file again with the same currency: the response identifies the existing dataset and inserts **zero** additional rows. Renaming the file does not bypass this protection. Different file bytes or a different currency create a separate dataset; this does not deduplicate overlapping sales across different source files.

The browser shows actual file-transfer progress, followed by a processing message while the server validates or saves. A timeout does not prove that a transaction failed: refresh or safely retry the same file. Switching connection tabs retains the upload state.

### CSV contract and cleaning

Files must have a `.csv` extension, be comma-separated UTF-8 text (a BOM is supported), and contain a header plus 1–10,000 non-empty sales rows. Maximum file size: **5 MiB**. A MIME type alone is not trusted as validation. All rows must pass validation; one bad row prevents the entire import.

| Column | Rule |
| --- | --- |
| `date` or `sale_date` | Required. `YYYY-MM-DD` or `YYYY/MM/DD`; calendar dates are checked and normalized to `YYYY-MM-DD`. Ambiguous day/month formats are rejected. |
| `product` | Required, at most 200 characters. Surrounding and repeated internal whitespace are removed. |
| `quantity` | Required positive whole number, at most 2147483647. |
| `revenue` | Total revenue for this row, at most two decimal places. Required if `unit_price` is missing. |
| `unit_price` | At most two decimal places. Required if `revenue` is missing. If both are given, `quantity × unit_price` must exactly equal revenue. |
| `sku` | Optional column. If present, every row needs a non-empty, case-sensitive SKU of at most 100 characters. A SKU cannot refer to conflicting product names. |
| `currency` | Optional column. If present, every value must match the currency selected for the dataset. No currency conversion is performed. |

Headers are trimmed and case-insensitive; `Unit Price` becomes `unit_price`. Duplicate headers, including both `date` and `sale_date`, are rejected. Amounts must be non-negative plain decimals without grouping separators, currency symbols or scientific notation. Zero revenue/price is valid; negative sales, fractional quantities, and returns are outside this phase.

Fully blank rows are skipped and counted. Extra columns are ignored with a warning. Missing critical fields are reported, never filled with invented business values. Validation reports physical file line numbers, including after quoted multiline fields, and shows at most 50 errors while reporting the total error count.

Without a SKU column, a trimmed, case-insensitive product name identifies products using a reserved `csv-name:` key. Supply consistent SKUs across files when you need a stable identity despite product name changes. Existing SKU/name conflicts are rejected at confirmation instead of overwriting stored products. Name-derived products and explicitly supplied SKUs are separate identities.

### Why reported revenue has its own column

Three units with total revenue **10.00** do not have an exact two-decimal unit price. The importer preserves **10.00** in `reported_revenue` and leaves `unit_price` null. The generated `revenue` column uses the reported total when provided, otherwise `quantity × unit_price`. A dash in the UI means no price was supplied. This prevents rounding away cents and preserves Phase 2 calculations for existing sales.

Use a consistent gross-revenue definition in each file. This phase does not infer taxes, discounts or net revenue from other columns.

### Trace a CSV row through the files

For `2026-02-01,Notebook,3,10.00`:

1. [CsvUpload.tsx](web/src/CsvUpload.tsx) sends multipart `file` and `currency` fields to `/api/upload/csv?preview=true`. Vite proxies `/api` to FastAPI.
2. [server/main.py](server/main.py) reads a bounded amount of file data. [csv_import.py](server/csv_import.py) validates and cleans it using Python's CSV parser and exact decimals. Preview returns without database writes.
3. Confirm sends the same file without `preview=true`. The server validates it again, then [database.py](server/database.py) creates/updates the schema and saves dataset metadata in one transaction.
4. [import_products.sql](server/sql/import_products.sql) bulk-inserts new products. [import_sales.sql](server/sql/import_sales.sql) bulk-inserts the sales and links products with a SQL join. Both use bound JSON parameters, not interpolated CSV text. Any failure rolls back metadata, products and sales together.
5. [models.py](server/models.py) serializes money as decimal strings. [DatabaseResults.tsx](web/src/DatabaseResults.tsx) selects the returned dataset ID and reloads the database counts and sales summaries. The row displays **10.00** revenue and no invented unit price.

Upload metadata includes the sanitized original filename, byte size, imported row count, source type, currency, timestamp and a content-derived source key. The application does not retain the raw CSV; multipart upload buffers are temporary. Local database data and upload directories remain Git-ignored. The checked-in [example CSV](web/public/sales-example.csv) contains only fictional data.

Existing checkouts need the pinned upload parser, [python-multipart](https://pypi.org/project/python-multipart/), installed in their virtual environment:

```sh
.venv/bin/python -m pip install -r requirements.txt
```

## What the database looks like

`sales` is the fact table at the center of the star. Each row is one product line from a source dataset, not an entire order. `users`, `datasets` and `products` describe those facts. The additional ownership links keep a sale's dataset and product under the same owner.

```mermaid
erDiagram
    users ||--o{datasets : owns
    users ||--o{products : owns
    users ||--o{sales : records
    datasets ||--o{sales : contains
    products ||--o{sales : identifies
```

| Table | Main columns | Purpose |
| --- | --- | --- |
| `users` | `id`, `local_key`, `display_name` | The local owner; this phase does not add sign-in. |
| `datasets` | `id`, `user_id`, `source_key`, `name`, `currency`, `source_type`, `original_filename`, `file_size`, `row_count` | A source of sales, with one currency and upload metadata. |
| `products` | `id`, `user_id`, `sku`, `name` | Stable product identities shared across the owner's datasets. |
| `sales` | `id`, `user_id`, `dataset_id`, `product_id`, `source_row`, `sale_date`, `quantity`, `unit_price`, `reported_revenue`, `revenue` | Dated product lines and their monetary facts. |

All four tables also have a creation timestamp. Read the initial [schema](server/sql/schema.sql) and the [Phase 3 migration](server/sql/phase3_csv.sql) for keys, constraints and indexes.

- PostgreSQL generates revenue from the reported total or `quantity × unit_price`. A sale retains its original price or reported amount even if future product prices change.
- Quantities must be positive whole units; prices may be zero but cannot be negative or NaN. Fractional units and returns need a later schema decision.
- Money uses `NUMERIC`, not floating point. The API returns decimal strings such as `"37.50"`; the frontend displays them without recalculating totals.
- A product SKU is unique per owner. A dataset's source key is unique per owner. A source row is unique within its dataset, making repeated seeding safe.
- Foreign keys reject missing references and mismatched owners. Referenced data cannot be deleted silently.
- Summaries always cover one dataset, so different currencies are never added together. The default dataset is the first by ID. Table counts cover the whole database.

## Start and try sample data

```sh
npm run dev
```

Open [BizPilot](http://127.0.0.1:5173). The **Database** card is selected by default. Click **Seed sample data** to create the tables and insert a fictional USD dataset. Seeding is an explicit POST action; merely opening the page or checking the connection does not write data.

Expected results in a fresh workspace:

| Check | Expected result |
| --- | --- |
| Table counts | 1 user, 1 dataset, 3 products, 9 sales |
| Total units / gross revenue | 23 / USD 401.00 |
| Product revenue | Canvas bag 150.00; Travel mug 126.00; Notebook 125.00 |
| Daily revenue, January 1–5, 2026 | 73.50; 50.00; 122.00; 80.50; 75.00 |

Click **Seed sample data** again: the counts and revenue stay the same. The seed runs as one transaction, rolls back on failure, and serializes concurrent seed requests. It never truncates tables or overwrites existing records. A timeout may occur after the server commits; refresh to check the result before retrying.

The card includes loading, empty and error states, a dataset selector, row counts, product revenue, daily trend, top three products by revenue and paginated sales. **Run check** refreshes connectivity and visible database results. **Refresh data** reloads table and sales data. Connection health and schema readiness are separate: PostgreSQL can be online before sales tables exist.

To create **empty tables without sample data**, keep the stack running and use:

```sh
.venv/bin/python -m server.migrate
```

Schema setup runs the initial schema and the repeatable Phase 3 migration, preserving existing sales and owner IDs. Importing or seeding also applies these migrations within its transaction. Neither the API nor the launcher changes the schema merely on startup; future structural changes require a new migration.

Press **Ctrl+C** in the terminal to stop services started by that launch. When a service is already running from this folder, the launcher reuses it and leaves it running.

**Fresh checkout only:** install Node.js 22.12 or later with npm and Python 3.12 with venv, then run `bash scripts/setup.sh` once. The local project already has these dependencies.

## Follow one input through the app

For the sample line **3 notebooks at USD 12.50**:

1. **Seed sample data** in [DatabaseResults.tsx](web/src/DatabaseResults.tsx) sends `POST /api/database/seed`. [main.tsx](web/src/main.tsx) places these results inside the Database card; [style.css](web/src/style.css) controls their layout.
2. [vite.config.ts](vite.config.ts) forwards `/api` to FastAPI on port 8000. [server/main.py](server/main.py) calls `seed_database()` in [server/database.py](server/database.py).
3. That function applies [schema.sql](server/sql/schema.sql) and [seed.sql](server/sql/seed.sql) in one transaction. SQL stores the line with generated revenue **37.50**.
4. React then requests `GET /api/database` and `GET /api/sales`. The database module joins product details to sales and runs the three summary SQL files below. [models.py](server/models.py) defines the JSON response and preserves exact decimal strings.
5. React displays the returned **37.50** in the sales table and the full dataset's **401.00** total. It performs no business calculations.

Verify this in the browser's Network panel: inspect the seed POST and following sales GET. Open the [raw sales response](http://127.0.0.1:5173/api/sales) or [FastAPI docs](http://127.0.0.1:8000/docs).

## API and example SQL

| Method / path | Result |
| --- | --- |
| `GET /api/health` | Existing `SELECT 1` connectivity check; 200 or 503. |
| `GET /api/database` | Connection result, schema readiness, missing tables, row counts and dataset list. |
| `POST /api/database/seed` | Creates the initial schema and idempotently inserts the sample; returns its dataset. |
| `GET /api/sales?dataset_id=1&limit=20&offset=0` | Sales and all three SQL summaries for one dataset. Dataset IDs are assigned by the database; use the ID returned by seeding. |
| `POST /upload/csv?preview=true` | Multipart `file` plus optional `currency` (default USD). Validate and return the first five cleaned rows without writes. |
| `POST /upload/csv` | Validate and import the complete file; 201 for a new dataset, 200 for an existing identical import. The browser uses the equivalent `/api/upload/csv` alias. |

CSV responses include `status`, `dataset_id`, `rows_inserted`, `rows_read`, `valid_rows`, `skipped_blank_rows`, `filename`, `currency`, `errors`, `error_count`, `warnings` and `preview`. Invalid CSV returns 422 with line-specific errors and zero inserted rows; oversized files return 413. Database failures return a sanitized 503. Preview is optional for direct API callers; the frontend always asks for confirmation after preview. The API revalidates on every request.

```sh
curl -F 'file=@web/public/sales-example.csv' -F 'currency=USD' \
  'http://127.0.0.1:8000/upload/csv?preview=true'
# Remove ?preview=true to confirm insertion from the command line.
```

`dataset_id` is optional and defaults to the first dataset by ID. `limit` defaults to 20, with a maximum of 100; `offset` defaults to zero. Summaries cover the whole selected dataset regardless of pagination. An empty initialized database returns an empty list and zero totals. Missing tables return 409, unknown datasets return 404, invalid query values return 422, and SQL failures return a sanitized 503 without credentials or raw database errors. API responses are not cached.

These are executable examples, used by the sales endpoint itself:

- [Revenue by product](server/sql/revenue_by_product.sql): `JOIN` product names, `GROUP BY` product, `SUM` units and revenue.
- [Daily trend](server/sql/daily_trend.sql): group by sale date in chronological order. Only days with recorded sales appear.
- [Top products](server/sql/top_products.sql): rank by revenue and use `LIMIT 3`; product ID breaks ties consistently.

The SQL files use psycopg's `%(dataset_id)s` placeholder. In a SQL editor replace it with a dataset ID from `/api/database`. Application code always binds request values as parameters, rather than inserting them into SQL text.

## Run checks

```sh
npm test              # isolated API tests; live SQL tests skipped
LIVE_DB=1 npm test    # real PostgreSQL queries while the local stack is running
npm run build         # type-check and build the frontend into dist/
```

Tests cover health, validation, CSV parsing and cleaning, preview without writes, decimal preservation, schema migration, atomic imports, product reuse, repeated/concurrent uploads, rollback, dataset isolation, constraints, pagination and known SQL summaries. Live SQL tests create and drop their own randomly named schema; they do not alter your application tables. The database role needs permission to create schemas for those tests.

## Database and local ports

The default database is PGlite, an embedded PostgreSQL build listening at `127.0.0.1:55432`. Its data lives in `.local/pglite/` and stays out of Git. This development server does not enforce password authentication. Use fictional data and keep it on loopback. The app has no authentication layer and is intended for the local single-user workspace.

To use a separate PostgreSQL server, set `BIZPILOT_DATABASE_URL` (or `DATABASE_URL`) in the launching shell before starting; the launcher then skips PGlite. Application tables live in the `public` schema; schema selection and SQL timeouts are scoped to each transaction. Keep credentials and real business data out of source files. The launcher also uses ports 5173 (Vite) and 8000 (FastAPI).

## Run with Docker

You can start the entire stack—**PostgreSQL 16**, **FastAPI backend**, and **React frontend (served via Nginx)**—with one command:

```sh
# Optional: copy .env.example to .env if you want to customize ports, DB credentials, or LLM API keys.
cp .env.example .env

# Build and start PostgreSQL, FastAPI, and Nginx/React together
docker compose up --build
```

Once healthy:
- Open the app at **[http://localhost:8080](http://localhost:8080)** (Analytics Dashboard, Sales Forecasting, AI Insights, and CSV Upload).
- Open interactive FastAPI docs at **[http://localhost:8080/docs](http://localhost:8080/docs)** (or `http://localhost:8000/docs`).
- Click **Seed sample data** or **Upload CSV** to initialize the tables inside PostgreSQL. Data is persisted in the `pgdata` Docker volume across restarts.

Useful Docker commands:

```sh
docker compose up -d --build   # start in the background
docker compose logs -f         # stream service logs
docker compose down            # stop containers (keeps PostgreSQL volume)
docker compose down -v         # stop containers AND wipe local PostgreSQL data
```

### Environment variables (Database & AI)

All secrets and connection settings come from environment variables—never hardcode keys or commit `.env`:

| Variable | Purpose |
| --- | --- |
| `BIZPILOT_DATABASE_URL` or `DATABASE_URL` | PostgreSQL connection URL (automatically normalized if `postgres://` is provided by a cloud host). Falls back to local PGlite when unset. |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Credentials used by the `db` container in [docker-compose.yml](docker-compose.yml) (defaults to `bizpilot`). |
| `FRONTEND_PORT` / `API_PORT` | Host ports exposed by Docker Compose (defaults: `8080` and `8000`). |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | Optional OpenAI credentials for Phase 6 AI Insights (default model: `gpt-4o-mini`). |
| `GROQ_API_KEY` / `GROQ_MODEL` | Optional Groq credentials for Phase 6 AI Insights (default model: `llama-3.3-70b-versatile`). |
| `BIZPILOT_LLM_BASE_URL` / `BIZPILOT_LLM_MODEL` | Optional local OpenAI-compatible LLM (e.g., Ollama at `http://host.docker.internal:11434/v1` from Docker). When no LLM is configured, AI Insights uses its grounded local SQL responder. |

## CI/CD and cloud deployment

- **GitHub Actions** ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs automatically on every push and pull request to `main`:
  1. Runs isolated FastAPI unit tests and full **live PostgreSQL SQL tests** against a `postgres:16-alpine` service container.
  2. Type-checks and builds the React frontend (`npm run build`).
  3. Validates `docker compose config` and builds both [Dockerfile.backend](Dockerfile.backend) and [Dockerfile.frontend](Dockerfile.frontend).
  4. On pushes to `main`, triggers an optional Render deploy hook if the `RENDER_DEPLOY_HOOK_URL` repository secret is configured.
- **Deploy to Render (free tier)**: Connect this GitHub repository in Render (**New → Blueprint**) using [render.yaml](render.yaml). Render provisions PostgreSQL, deploys both Docker containers, injects `DATABASE_URL` automatically, and gives you a Deploy Hook URL to store as `RENDER_DEPLOY_HOOK_URL` in GitHub Secrets for automatic deploys after CI passes.

## Learning exercise

Why would dividing a row's revenue of 10.00 by its quantity of 3, then rounding the unit price to two decimal places, change the final revenue?
