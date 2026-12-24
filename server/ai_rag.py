"""Simple, transparent Retrieval-Augmented Generation (RAG) for BizPilot sales data.

RAG Flow (executed per POST /ai/chat request):
1. RETRIEVE: Inspect the user's question to select only the relevant SQL summaries
   and forecasts (KPI summary, top products, category breakdown, trend, 7/30-day
   forecast) from PostgreSQL inside one read-only snapshot.
2. AUGMENT: Format those exact server-computed facts into a structured, grounded
   context block alongside strict system instructions prohibiting invented numbers.
3. GENERATE: Send the augmented prompt + recent chat turns to a configured
   OpenAI-compatible LLM (OpenAI, Groq, or a local server such as Ollama/LM Studio)
   over httpx. If no external LLM is configured (or the upstream call fails), fall
   back cleanly to a deterministic grounded synthesizer using the exact same context.
4. CITE: Return both the plain-English answer and the exact retrieved `sources`
   so the frontend can show which database facts backed the response.
"""

from dataclasses import dataclass
from decimal import Decimal
import os
import re

import httpx

LLM_TIMEOUT_SECONDS = 15.0

SYSTEM_PROMPT = (
    "You are BizPilot AI, a concise, accurate business analytics assistant. "
    "Answer the user's question using ONLY the RETRIEVED BUSINESS DATA provided below. "
    "Rules:\n"
    "1. Quote exact numbers and currency codes verbatim from the retrieved data; never invent or recalculate figures.\n"
    "2. If the retrieved data does not contain what the user asked for, say so plainly.\n"
    "3. Keep answers clear, structured, and under 180 words unless detail is explicitly requested."
)


@dataclass(frozen=True)
class LLMConfig:
    provider: str
    model: str
    base_url: str | None
    api_key: str | None


def detect_llm_config() -> LLMConfig:
    """Resolve optional LLM credentials from environment variables (never hardcoded)."""
    explicit = os.getenv("BIZPILOT_LLM_PROVIDER", "").strip().lower()
    custom_base = os.getenv("BIZPILOT_LLM_BASE_URL", "").strip().rstrip("/")
    custom_key = os.getenv("BIZPILOT_LLM_API_KEY", "").strip()
    custom_model = os.getenv("BIZPILOT_LLM_MODEL", "").strip()

    if explicit == "grounded_fallback":
        return LLMConfig("grounded_fallback", "deterministic-rag", None, None)

    openai_key = os.getenv("OPENAI_API_KEY", "").strip()
    groq_key = os.getenv("GROQ_API_KEY", "").strip()

    if explicit == "openai" or (not explicit and openai_key):
        if openai_key or custom_key:
            return LLMConfig(
                provider="openai",
                model=custom_model or os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip() or "gpt-4o-mini",
                base_url=custom_base or os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").strip().rstrip("/"),
                api_key=custom_key or openai_key,
            )

    if explicit == "groq" or (not explicit and groq_key):
        if groq_key or custom_key:
            return LLMConfig(
                provider="groq",
                model=custom_model or os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile").strip() or "llama-3.3-70b-versatile",
                base_url=custom_base or "https://api.groq.com/openai/v1",
                api_key=custom_key or groq_key,
            )

    if explicit == "local" or custom_base:
        return LLMConfig(
            provider="local",
            model=custom_model or "llama3.2",
            base_url=custom_base or "http://127.0.0.1:11434/v1",
            api_key=custom_key or None,
        )

    return LLMConfig("grounded_fallback", "deterministic-rag", None, None)


def plan_retrieval(question: str) -> dict:
    """Route a user question to the minimal set of database summaries needed for RAG."""
    q = question.lower()
    intents: list[str] = ["summary"]

    wants_products = bool(re.search(
        r"\b(product|products|item|items|sku|best\s*sell|top\s*sell|popular|worst|lowest\s*product|merch)\b", q
    ))
    wants_categories = bool(re.search(
        r"\b(categor(?:y|ies)|breakdown|segment|mix|share|department|group)\b", q
    ))
    wants_trend = bool(re.search(
        r"\b(trend|trending|daily|monthly|by\s+day|per\s+day|peak|peaked|best\s+day|highest\s+day|lowest\s+day|over\s+time|history|growth|pattern)\b", q
    ))
    wants_forecast = bool(re.search(
        r"\b(forecast|predict|projection|projected|future|next\s+\d+|next\s+week|next\s+month|upcoming|outlook|expect)\b", q
    ))
    wants_overview = bool(re.search(
        r"\b(overview|summary|summarize|executive|report|how\s+is|how\s+are|business|everything|insight|insights|all)\b", q
    ))

    if wants_products or wants_overview:
        intents.append("top_products")
    if wants_categories or wants_overview:
        intents.append("category_breakdown")
    if wants_trend or wants_overview:
        intents.append("revenue_trend")
    if wants_forecast or wants_overview:
        intents.append("forecast")

    # If the question didn't match a narrow keyword (e.g. a general business question),
    # retrieve top products and categories alongside KPIs so the LLM has useful context.
    if len(intents) == 1 and not re.search(r"\b(revenue|sales|total|order|orders|aov|average|units)\b", q):
        intents.extend(["top_products", "category_breakdown", "revenue_trend", "forecast"])

    forecast_horizon = 30 if re.search(r"\b(30|thirty|month|monthly|next\s+month)\b", q) else 7
    trend_granularity = "monthly" if re.search(r"\b(month|monthly)\b", q) else "daily"

    return {
        "intents": intents,
        "forecast_horizon": forecast_horizon,
        "trend_granularity": trend_granularity,
    }


def _fmt(amount: Decimal | str | int, currency: str) -> str:
    return f"{currency} {amount}"


def build_rag_sources(retrieved: dict) -> list[dict]:
    """Convert raw database slices into clean UI-ready citation objects."""
    dataset = retrieved["dataset"]
    currency = dataset["currency"] if dataset else "USD"
    sources: list[dict] = []

    summary = retrieved.get("summary")
    if summary is not None:
        date_span = (
            f"{summary['min_date']} to {summary['max_date']}"
            if summary.get("min_date") and summary.get("max_date")
            else "No recorded dates"
        )
        sources.append({
            "key": "summary",
            "title": "Sales Summary KPIs",
            "summary": (
                f"Total revenue {_fmt(summary['total_revenue'], currency)}, "
                f"{summary['total_orders']} orders, {summary['total_units']} units, "
                f"AOV {_fmt(summary['average_order_value'], currency)}."
            ),
            "records": [
                {"metric": "Total Revenue", "value": _fmt(summary["total_revenue"], currency)},
                {"metric": "Total Orders", "value": str(summary["total_orders"])},
                {"metric": "Total Units", "value": str(summary["total_units"])},
                {"metric": "Average Order Value (AOV)", "value": _fmt(summary["average_order_value"], currency)},
                {"metric": "Dataset Date Range", "value": date_span},
            ],
        })

    products = retrieved.get("top_products")
    if products is not None:
        leader = products[0] if products else None
        sources.append({
            "key": "top_products",
            "title": "Top 5 Products by Revenue",
            "summary": (
                f"Leader: {leader['product']} ({_fmt(leader['revenue'], currency)}, {leader['units']} units)."
                if leader else "No product sales found in this range."
            ),
            "records": [
                {
                    "product": row["product"],
                    "category": row["category"],
                    "revenue": _fmt(row["revenue"], currency),
                    "units": str(row["units"]),
                    "orders": str(row["orders"]),
                }
                for row in products
            ],
        })

    categories = retrieved.get("category_breakdown")
    if categories is not None:
        top_cat = categories[0] if categories else None
        sources.append({
            "key": "category_breakdown",
            "title": "Category Revenue Breakdown",
            "summary": (
                f"Top category: {top_cat['category']} ({top_cat['revenue_share_pct']}% · {_fmt(top_cat['revenue'], currency)})."
                if top_cat else "No category data found in this range."
            ),
            "records": [
                {
                    "category": row["category"],
                    "revenue": _fmt(row["revenue"], currency),
                    "share": f"{row['revenue_share_pct']}%",
                    "orders": str(row["orders"]),
                }
                for row in categories
            ],
        })

    trend = retrieved.get("revenue_trend")
    if trend is not None:
        points = trend["points"]
        granularity = trend["granularity"]
        if points:
            peak = max(points, key=lambda p: p["revenue"])
            low = min(points, key=lambda p: p["revenue"])
            trend_summary = (
                f"{len(points)} {granularity} buckets · Peak {peak['period']} "
                f"({_fmt(peak['revenue'], currency)}), lowest {low['period']} ({_fmt(low['revenue'], currency)})."
            )
        else:
            trend_summary = f"No {granularity} trend data found in this range."
        # Keep the last 10 periods in the UI citation table for readability.
        sources.append({
            "key": "revenue_trend",
            "title": f"Revenue Trend ({granularity.title()})",
            "summary": trend_summary,
            "records": [
                {
                    "period": pt["period"],
                    "revenue": _fmt(pt["revenue"], currency),
                    "orders": str(pt["orders"]),
                    "units": str(pt["units"]),
                }
                for pt in points[-10:]
            ],
        })

    forecast = retrieved.get("forecast")
    if forecast is not None:
        horizon = forecast["horizon_days"]
        first_pt = forecast["forecast"][0] if forecast["forecast"] else None
        last_pt = forecast["forecast"][-1] if forecast["forecast"] else None
        fc_records = [
            {"metric": f"Projected {horizon}-Day Revenue", "value": _fmt(forecast["projected_total_revenue"], currency)},
            {"metric": "Projected Daily Average", "value": f"{_fmt(forecast['projected_daily_average'], currency)}/day"},
            {"metric": "Historical Daily Average", "value": f"{_fmt(forecast['historical_daily_average'], currency)}/day"},
            {"metric": "Trend Direction", "value": f"{forecast['trend_direction']} ({forecast['daily_trend_slope']}/day)"},
            {"metric": "Model", "value": f"{forecast['model_method']} ({forecast['confidence_level']}% band)"},
        ]
        if first_pt and last_pt:
            fc_records.append({
                "metric": "Forecast Window",
                "value": f"{first_pt['date']} to {last_pt['date']}",
            })
        for prod in forecast.get("top_product_forecasts", []):
            fc_records.append({
                "metric": f"Top Product Forecast · {prod['product']}",
                "value": f"{_fmt(prod['projected_total_revenue'], currency)} ({prod['trend_direction']})",
            })
        sources.append({
            "key": "forecast",
            "title": f"{horizon}-Day Sales Forecast",
            "summary": (
                f"Projected {_fmt(forecast['projected_total_revenue'], currency)} over next {horizon} days "
                f"({_fmt(forecast['projected_daily_average'], currency)}/day, {forecast['trend_direction']} trend)."
                if forecast["forecast"] else "Insufficient sales history to generate a forecast."
            ),
            "records": fc_records,
        })

    return sources


def format_rag_context(retrieved: dict, sources: list[dict]) -> str:
    """Serialize retrieved database summaries into a concise prompt context block."""
    dataset = retrieved["dataset"]
    lines = ["RETRIEVED BUSINESS DATA:"]
    if dataset:
        lines.append(f"Dataset: {dataset['name']} (ID {dataset['id']}, currency: {dataset['currency']})")
    else:
        lines.append("Dataset: None (database has no imported datasets yet)")
    if retrieved.get("start_date") or retrieved.get("end_date"):
        lines.append(
            f"Active date filter: {retrieved.get('start_date') or 'beginning'} to {retrieved.get('end_date') or 'latest'}"
        )
    for src in sources:
        lines.append(f"\n[{src['title']}]")
        lines.append(f"Summary: {src['summary']}")
        for rec in src["records"]:
            pairs = ", ".join(f"{k}: {v}" for k, v in rec.items())
            lines.append(f"- {pairs}")
    return "\n".join(lines)


def call_openai_compatible_llm(
    config: LLMConfig,
    context_text: str,
    question: str,
    history: list[dict],
) -> str:
    """Call OpenAI, Groq, or a local OpenAI-compatible server (e.g. Ollama) via httpx."""
    if not config.base_url:
        raise RuntimeError("No LLM base URL configured.")

    messages = [
        {"role": "system", "content": f"{SYSTEM_PROMPT}\n\n{context_text}"},
    ]
    # Include up to 6 recent chat turns for natural follow-up context.
    for turn in history[-6:]:
        messages.append({"role": turn["role"], "content": turn["content"]})
    messages.append({"role": "user", "content": question})

    headers = {"Content-Type": "application/json"}
    if config.api_key:
        headers["Authorization"] = f"Bearer {config.api_key}"

    payload = {
        "model": config.model,
        "messages": messages,
        "temperature": 0.2,
        "max_tokens": 450,
    }
    with httpx.Client(timeout=LLM_TIMEOUT_SECONDS) as client:
        response = client.post(f"{config.base_url}/chat/completions", headers=headers, json=payload)
        response.raise_for_status()
        body = response.json()

    choices = body.get("choices") or []
    content = (choices[0].get("message") or {}).get("content", "") if choices else ""
    answer = content.strip()
    if not answer:
        raise RuntimeError("LLM returned an empty response.")
    return answer


def synthesize_grounded_answer(retrieved: dict, intents: list[str]) -> str:
    """Deterministic grounded responder used when no external LLM key is configured.

    Uses the exact same retrieved PostgreSQL facts that would be sent to an LLM,
    ensuring accurate, hallucination-free answers immediately out of the box.
    """
    dataset = retrieved["dataset"]
    if not dataset:
        return (
            "There are no sales datasets in your database yet. "
            "Seed the sample data or upload a CSV file first, then ask about revenue, products, trends, or forecasts."
        )

    currency = dataset["currency"]
    summary = retrieved.get("summary")
    if summary and summary["total_orders"] == 0:
        return (
            f"No sales rows matched your current filters in {dataset['name']}. "
            "Try clearing the date filter or selecting a dataset with recorded sales."
        )

    sections: list[str] = []

    if summary is not None and (
        len(intents) == 1 or "summary" in intents
    ):
        span = (
            f" ({summary['min_date']} to {summary['max_date']})"
            if summary.get("min_date") and summary.get("max_date")
            else ""
        )
        sections.append(
            f"**{dataset['name']}**{span} generated **{_fmt(summary['total_revenue'], currency)}** "
            f"across **{summary['total_orders']} orders** ({summary['total_units']} units sold), "
            f"for an Average Order Value (AOV) of **{_fmt(summary['average_order_value'], currency)}**."
        )

    products = retrieved.get("top_products")
    if products:
        top_lines = [
            f"- **{row['product']}** ({row['category']}): {_fmt(row['revenue'], currency)} "
            f"({row['units']} units, {row['orders']} orders)"
            for row in products[:5]
        ]
        sections.append("**Top products by revenue:**\n" + "\n".join(top_lines))

    categories = retrieved.get("category_breakdown")
    if categories:
        cat_lines = [
            f"- **{row['category']}**: {_fmt(row['revenue'], currency)} ({row['revenue_share_pct']}% share, {row['orders']} orders)"
            for row in categories
        ]
        sections.append("**Category breakdown:**\n" + "\n".join(cat_lines))

    trend = retrieved.get("revenue_trend")
    if trend and trend["points"]:
        points = trend["points"]
        peak = max(points, key=lambda p: p["revenue"])
        low = min(points, key=lambda p: p["revenue"])
        first_pt, last_pt = points[0], points[-1]
        sections.append(
            f"**{trend['granularity'].title()} trend:** Across {len(points)} recorded periods "
            f"({first_pt['period']} to {last_pt['period']}), revenue peaked on **{peak['period']}** "
            f"at **{_fmt(peak['revenue'], currency)}** and dipped lowest on **{low['period']}** "
            f"at **{_fmt(low['revenue'], currency)}**."
        )

    forecast = retrieved.get("forecast")
    if forecast and forecast["forecast"]:
        horizon = forecast["horizon_days"]
        first_f, last_f = forecast["forecast"][0], forecast["forecast"][-1]
        fc_text = (
            f"**{horizon}-day sales forecast ({first_f['date']} to {last_f['date']}):** "
            f"Projected total revenue is **{_fmt(forecast['projected_total_revenue'], currency)}** "
            f"(**{_fmt(forecast['projected_daily_average'], currency)}/day** vs. "
            f"{_fmt(forecast['historical_daily_average'], currency)}/day historical avg), "
            f"following a **{forecast['trend_direction']}** trend ({forecast['daily_trend_slope']}/day, "
            f"{forecast['confidence_level']}% confidence band)."
        )
        top_prods = forecast.get("top_product_forecasts") or []
        if top_prods:
            lead = top_prods[0]
            fc_text += (
                f" Leading projected product: **{lead['product']}** at "
                f"**{_fmt(lead['projected_total_revenue'], currency)}** over {horizon} days."
            )
        sections.append(fc_text)

    return "\n\n".join(sections)


def generate_rag_response(question: str, retrieved: dict, intents: list[str], history: list[dict]) -> dict:
    """Run Steps 2-4 of the RAG pipeline (Augment -> Generate -> Cite)."""
    sources = build_rag_sources(retrieved)
    context_text = format_rag_context(retrieved, sources)
    config = detect_llm_config()

    note: str | None = None
    used_external_llm = False

    if config.provider in ("openai", "groq", "local"):
        try:
            answer = call_openai_compatible_llm(config, context_text, question, history)
            used_external_llm = True
            provider = config.provider
            model = config.model
        except (httpx.HTTPError, RuntimeError, ValueError):
            # Fail safely without leaking API keys or upstream error internals.
            answer = synthesize_grounded_answer(retrieved, intents)
            provider = "grounded_fallback"
            model = "deterministic-rag"
            note = (
                f"Could not reach the configured {config.provider} LLM. "
                "Answered directly from retrieved PostgreSQL facts."
            )
    else:
        answer = synthesize_grounded_answer(retrieved, intents)
        provider = "grounded_fallback"
        model = "deterministic-rag"
        note = (
            "No LLM API key configured (set OPENAI_API_KEY, GROQ_API_KEY, or BIZPILOT_LLM_BASE_URL "
            "to enable live LLM generation). Showing a grounded answer built directly from retrieved SQL data."
        )

    return {
        "dataset": retrieved["dataset"],
        "question": question,
        "answer": answer,
        "intents": intents,
        "provider": provider,
        "model": model,
        "used_external_llm": used_external_llm,
        "note": note,
        "sources": sources,
    }
