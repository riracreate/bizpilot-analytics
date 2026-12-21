"""BizPilot's first route. Vite forwards browser requests under /api here."""

import os

import psycopg
from fastapi import FastAPI, Response
from pydantic import BaseModel

from .database import CHECK_SQL, check_database

app = FastAPI(title="BizPilot API", version="0.1.0")


class Health(BaseModel):
    status: str
    database: str
    query: str
    result: int | None


@app.get("/api/health", response_model=Health, responses={503: {"model": Health}})
def health(response: Response) -> Health:
    """Check SQL connectivity without returning the connection string or credentials."""
    response.headers["Cache-Control"] = "no-store"
    database = "PostgreSQL" if os.getenv("BIZPILOT_DATABASE_URL") else "PGlite"
    try:
        result = check_database()
    except psycopg.Error:
        result = None
    if result != 1:
        response.status_code = 503
        return Health(status="unavailable", database=database, query=CHECK_SQL, result=None)
    return Health(status="ok", database=database, query=CHECK_SQL, result=result)
