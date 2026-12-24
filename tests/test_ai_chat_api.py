"""Isolated unit tests for Phase 6 RAG routing, LLM integration and POST /ai/chat."""

import asyncio
from datetime import date
from decimal import Decimal

import httpx
import psycopg
import pytest
from httpx import ASGITransport, AsyncClient

from server import ai_rag, main
from server.database import DatasetNotFound, SchemaNotReady


def post_chat(body: dict, path: str = "/ai/chat"):
    async def send():
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as client:
            return await client.post(path, json=body)
    return asyncio.run(send())


def test_rag_plan_retrieval_routes_intents_and_horizons():
    rev = ai_rag.plan_retrieval("What is my total revenue and average order value?")
    assert rev["intents"] == ["summary"]

    prod = ai_rag.plan_retrieval("What are my top selling products?")
    assert "summary" in prod["intents"] and "top_products" in prod["intents"]
    assert "forecast" not in prod["intents"]

    cat = ai_rag.plan_retrieval("What are my top products and leading category?")
    assert "top_products" in cat["intents"] and "category_breakdown" in cat["intents"]

    trend = ai_rag.plan_retrieval("How is monthly revenue trending over time?")
    assert "revenue_trend" in trend["intents"] and trend["trend_granularity"] == "monthly"

    fc7 = ai_rag.plan_retrieval("What is my sales forecast for next week?")
    assert "forecast" in fc7["intents"] and fc7["forecast_horizon"] == 7

    fc30 = ai_rag.plan_retrieval("Predict revenue for the next 30 days")
    assert "forecast" in fc30["intents"] and fc30["forecast_horizon"] == 30
    assert "revenue_trend" not in fc30["intents"]

    overview = ai_rag.plan_retrieval("Give me an executive summary of the business")
    assert set(overview["intents"]) == {
        "summary", "top_products", "category_breakdown", "revenue_trend", "forecast"
    }


def test_detect_llm_config_prefers_env_providers(monkeypatch):
    for var in ("BIZPILOT_LLM_PROVIDER", "BIZPILOT_LLM_BASE_URL", "BIZPILOT_LLM_API_KEY",
                "BIZPILOT_LLM_MODEL", "OPENAI_API_KEY", "GROQ_API_KEY"):
        monkeypatch.delenv(var, raising=False)

    assert ai_rag.detect_llm_config().provider == "grounded_fallback"

    monkeypatch.setenv("GROQ_API_KEY", "test-groq")
    cfg = ai_rag.detect_llm_config()
    assert cfg.provider == "groq" and cfg.api_key == "test-groq"

    monkeypatch.setenv("OPENAI_API_KEY", "test-openai")
    cfg = ai_rag.detect_llm_config()
    assert cfg.provider == "openai" and cfg.model == "gpt-4o-mini"

    monkeypatch.delenv("OPENAI_API_KEY")
    monkeypatch.delenv("GROQ_API_KEY")
    monkeypatch.setenv("BIZPILOT_LLM_BASE_URL", "http://127.0.0.1:11434/v1")
    cfg = ai_rag.detect_llm_config()
    assert cfg.provider == "local" and cfg.base_url == "http://127.0.0.1:11434/v1"


@pytest.mark.parametrize("payload", [
    {"question": ""},
    {"question": "   "},
    {"question": "x" * 1001},
    {"question": "revenue", "dataset_id": 0},
    {"question": "revenue", "start_date": "2026-02-10", "end_date": "2026-02-01"},
    {"question": "revenue", "history": [{"role": "user", "content": "hi"}] * 11},
])
def test_invalid_chat_requests_rejected_before_db(monkeypatch, payload):
    def unexpected(*_args, **_kwargs):
        pytest.fail("Invalid chat payload must be rejected before querying SQL")
    monkeypatch.setattr(main, "retrieve_rag_context", unexpected)
    assert post_chat(payload).status_code == 422


@pytest.mark.parametrize("error,status", [(SchemaNotReady, 409), (DatasetNotFound, 404)])
def test_actionable_chat_database_errors(monkeypatch, error, status):
    def fail(*_args, **_kwargs):
        raise error
    monkeypatch.setattr(main, "retrieve_rag_context", fail)
    response = post_chat({"question": "What is my total revenue?"})
    assert response.status_code == status
    assert response.json()["detail"]


@pytest.mark.parametrize("path", ["/ai/chat", "/api/ai/chat"])
def test_chat_database_failure_is_sanitized(monkeypatch, path):
    def fail(*_args, **_kwargs):
        raise psycopg.OperationalError("private-secret-db-password")
    monkeypatch.setattr(main, "retrieve_rag_context", fail)
    response = post_chat({"question": "Total revenue?"}, path=path)
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"
    assert "private" not in response.text and "secret" not in response.text


@pytest.mark.parametrize("path", ["/ai/chat", "/api/ai/chat"])
def test_chat_passes_retrieved_context_to_external_llm_and_returns_sources(monkeypatch, path):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-never-leak")
    monkeypatch.delenv("BIZPILOT_LLM_PROVIDER", raising=False)

    def mock_retrieve(**_kwargs):
        return {
            "dataset": {"id": 1, "name": "Demo", "currency": "USD"},
            "start_date": None,
            "end_date": None,
            "summary": {
                "total_revenue": Decimal("401.00"), "total_orders": 9,
                "total_units": 23, "average_order_value": Decimal("44.56"),
                "min_date": date(2026, 1, 1), "max_date": date(2026, 1, 5),
            },
            "top_products": [
                {"product_id": 1, "sku": "DEMO-BAG", "product": "Canvas bag",
                 "category": "Accessories", "orders": 3, "units": 6, "revenue": Decimal("150.00")}
            ],
        }

    captured = {}

    def mock_llm(config, context_text, question, history):
        captured["provider"] = config.provider
        captured["context"] = context_text
        captured["question"] = question
        captured["history"] = history
        return "Your top product is Canvas bag at USD 150.00 out of USD 401.00 total revenue."

    monkeypatch.setattr(main, "retrieve_rag_context", mock_retrieve)
    monkeypatch.setattr(ai_rag, "call_openai_compatible_llm", mock_llm)

    response = post_chat({
        "question": "What are my top products?",
        "dataset_id": 1,
        "history": [{"role": "user", "content": "Hello"}],
    }, path=path)
    assert response.status_code == 200
    body = response.json()
    assert body["used_external_llm"] is True
    assert body["provider"] == "openai"
    assert "Canvas bag" in body["answer"]
    assert captured["provider"] == "openai"
    assert "USD 401.00" in captured["context"] and "Canvas bag" in captured["context"]
    assert [s["key"] for s in body["sources"]] == ["summary", "top_products"]


def test_external_llm_error_falls_back_safely_without_leaking_key(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-super-secret-token")
    monkeypatch.delenv("BIZPILOT_LLM_PROVIDER", raising=False)

    def mock_retrieve(**_kwargs):
        return {
            "dataset": {"id": 1, "name": "Demo", "currency": "USD"},
            "start_date": None,
            "end_date": None,
            "summary": {
                "total_revenue": Decimal("401.00"), "total_orders": 9,
                "total_units": 23, "average_order_value": Decimal("44.56"),
                "min_date": date(2026, 1, 1), "max_date": date(2026, 1, 5),
            },
        }

    def broken_llm(*_args, **_kwargs):
        raise httpx.ConnectError("Failed with Bearer sk-super-secret-token")

    monkeypatch.setattr(main, "retrieve_rag_context", mock_retrieve)
    monkeypatch.setattr(ai_rag, "call_openai_compatible_llm", broken_llm)

    response = post_chat({"question": "What is my total revenue?"})
    assert response.status_code == 200
    body = response.json()
    assert body["used_external_llm"] is False
    assert body["provider"] == "grounded_fallback"
    assert "USD 401.00" in body["answer"]
    assert "sk-super-secret-token" not in response.text
