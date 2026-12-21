# BizPilot

A single-user web project for exploring business data. This first milestone checks one complete round trip from the browser to PostgreSQL and back. It doesn't import customer data, create sales tables or call an AI provider.

## Start the workspace

From this folder on macOS or Linux, start all three services with one command.

```sh
npm run dev
```

Open [BizPilot](http://127.0.0.1:5173). Click **Run check** and select **Frontend**, **Backend** or **Database**. The green result comes from a live SQL query. The page also shows the response body, status code and request time. Press **Ctrl+C** in the terminal to stop services started by that launch. When a service is already running from this folder, the launcher reuses it and leaves it running. On macOS you can quit a previously started process in Activity Monitor.

**Fresh checkout only** — install Node.js 22.12 or later with npm, plus Python 3.12 with venv. Run `bash scripts/setup.sh` once before `npm run dev`. The script creates an isolated Python environment, installs the pinned packages and runs `npm ci`. The local project already has these dependencies.

## Follow one request

| Step | Code | What to look for |
| --- | --- | --- |
| 1 | [web/src/main.tsx](web/src/main.tsx) | Clicking the button calls `refresh()`, which uses `fetch("/api/health")`. |
| 2 | [vite.config.ts](vite.config.ts) | Vite forwards requests under `/api` to FastAPI on port 8000. |
| 3 | [server/main.py](server/main.py) | The route calls `check_database()` and selects HTTP 200 or 503. |
| 4 | [server/database.py](server/database.py) | The psycopg driver executes `SELECT 1 AS result` and reads the first value. |
| 5 | [web/src/main.tsx](web/src/main.tsx) | React stores the JSON in state and renders the status. Tailwind and [style.css](web/src/style.css) handle the layout. |

Inspect the [raw response](http://127.0.0.1:5173/api/health) or [FastAPI docs](http://127.0.0.1:8000/docs). The docs use Swagger UI assets from a CDN. The connection check itself works locally after installation.

## Run checks

```sh
npm test              # isolated API tests, live test skipped
LIVE_DB=1 npm test    # include a real query while the local stack is running
npm run build         # type-check, then build the frontend into dist/
```

The tests cover success, unavailable database, invalid query result and an optional real connection. A 503 means the API responded but couldn't confirm a valid query. If the API is unreachable, check the terminal running the stack.

## Database and local ports

The default database is [PGlite](https://pglite.dev/docs/pglite-socket), an embedded PostgreSQL build with a development server on `127.0.0.1:55432`. Its data lives in `.local/pglite/` and stays out of Git. This local server does not enforce password authentication. Use sample data only, keep it on loopback and avoid shared machines. To use a separate PostgreSQL server, set `BIZPILOT_DATABASE_URL` in the launching shell before starting. The launcher then skips PGlite. Keep credentials out of source files. No .env file is needed or loaded.

The launcher uses ports 5173, 8000 and, in local database mode, 55432. If one is busy, check whether BizPilot is already running before starting another copy.

## First learning exercise

In the browser's Network panel, click **Run check**. Find the request called `health`. Explain the difference between the HTTP status 200 and the SQL result 1. Then read `test_wrong_result_is_unhealthy` in [tests/test_health.py](tests/test_health.py) and predict the status for a SQL result of 0.

**Next milestone** — design an orders table and agree how to handle duplicates, returns and amounts before writing the first CSV importer.
