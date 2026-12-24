"""Lightweight, fast server-side sales forecasting with confidence bounds.

Approach (chosen for speed, interpretability, and zero heavy training per request):
1. Align recorded daily sales onto a chronological calendar window (capped at the
   most recent 365 days so runtime stays O(n) and sub-millisecond).
2. With 3+ calendar days of history, fit a closed-form Ordinary Least Squares (OLS)
   linear trend y = b + m*t, then project forward using a damped trend factor
   (phi = 0.85) so 30-day forecasts taper realistically instead of exploding or
   crashing linearly from short-term noise.
3. With 1-2 days of history, fall back cleanly to a constant moving-average baseline.
4. Estimate an 80% prediction interval from in-sample residual standard error,
   widening modestly across the forecast horizon and clamping lower bounds at 0.00.
"""

from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
import math

MAX_HISTORY_WINDOW_DAYS = 365
TREND_DAMPING = 0.85
CONFIDENCE_LEVEL_PCT = 80
Z_SCORE_80 = 1.2816
TWO_PLACES = Decimal("0.01")


def _money(value: float) -> Decimal:
    """Convert a non-negative float back to a 2-decimal currency amount."""
    clamped = max(0.0, value)
    return Decimal(str(clamped)).quantize(TWO_PLACES, rounding=ROUND_HALF_UP)


def _signed_money(value: float) -> Decimal:
    """Convert a signed slope value (can be negative) to a 2-decimal Decimal."""
    return Decimal(str(value)).quantize(TWO_PLACES, rounding=ROUND_HALF_UP)


def _damped_step_sum(step: int, phi: float = TREND_DAMPING) -> float:
    """Cumulative damped trend weight sum_{k=1..step} phi^k."""
    return phi * (1.0 - phi ** step) / (1.0 - phi)


def _horizon_variance_growth(step: int, n: int, phi: float = TREND_DAMPING) -> float:
    """Modest horizon-widening term for damped trend uncertainty."""
    cumulative_sq = (1.0 - (phi ** (2 * step))) / (1.0 - phi ** 2)
    return 1.0 + (1.0 / n) + (cumulative_sq / n)


def build_forecast(
    daily_rows: list[dict],
    horizon: int,
    window_start: date | None = None,
    window_end: date | None = None,
) -> dict:
    """Compute historical points, future predictions with bounds, and forecast KPIs.

    Parameters:
        daily_rows: Chronological list of dicts with keys `sale_date` (date),
            `revenue` (Decimal), `orders` (int), `units` (int).
        horizon: Number of future days to predict (7 or 30).
        window_start / window_end: Optional calendar bounds (used so per-product
            forecasts share the dataset's full calendar span instead of overstating
            run-rates on days a product had zero sales).
    """
    if not daily_rows:
        return {
            "model_method": "insufficient_data",
            "confidence_level": CONFIDENCE_LEVEL_PCT,
            "history_days": 0,
            "recorded_days": 0,
            "historical_daily_average": Decimal("0.00"),
            "projected_total_revenue": Decimal("0.00"),
            "projected_daily_average": Decimal("0.00"),
            "daily_trend_slope": Decimal("0.00"),
            "trend_direction": "flat",
            "historical": [],
            "forecast": [],
        }

    # Build lookup of recorded daily totals while preserving exact Decimal values.
    by_date = {row["sale_date"]: row for row in daily_rows}
    last_date = window_end or max(by_date)
    earliest_date = window_start or min(by_date)
    # Cap calibration window to the most recent 365 calendar days for fast O(1)-like execution.
    effective_start = max(earliest_date, last_date - timedelta(days=MAX_HISTORY_WINDOW_DAYS - 1))
    span_days = (last_date - effective_start).days + 1

    # Dense daily series used to fit the model (missing calendar days contribute 0.0 revenue).
    y_values = [
        float(by_date[effective_start + timedelta(days=offset)]["revenue"])
        if (effective_start + timedelta(days=offset)) in by_date
        else 0.0
        for offset in range(span_days)
    ]
    n = len(y_values)
    mean_y = sum(y_values) / n

    if n < 3:
        # Moving-average baseline when fewer than 3 days of history exist.
        method = "moving_average_baseline"
        slope = 0.0
        end_level = mean_y
        # Simple 20% uncertainty band when residual degrees of freedom are unavailable.
        base_spread = mean_y * 0.20
    else:
        # Closed-form Ordinary Least Squares (OLS) linear trend: y = intercept + slope * t.
        method = "damped_linear_regression"
        mean_t = (n - 1) / 2.0
        s_tt = sum((t - mean_t) ** 2 for t in range(n))
        s_ty = sum((t - mean_t) * (y_values[t] - mean_y) for t in range(n))
        raw_slope = s_ty / s_tt if s_tt else 0.0

        # Regularize (shrink) the slope toward zero on short histories so 4-7 days of noise
        # cannot over-extrapolate; as history grows (30+ days), weight approaches 1.0.
        shrinkage = (n - 2) / (n + 5)
        slope = raw_slope * shrinkage
        intercept = mean_y - slope * mean_t
        end_level = intercept + slope * (n - 1)

        # Residual standard error measures how closely historical days follow the fitted trend.
        sse = sum((y_values[t] - (intercept + slope * t)) ** 2 for t in range(n))
        residual_std = math.sqrt(sse / (n - 2))
        base_spread = Z_SCORE_80 * residual_std

    forecast_points = []
    projected_total = Decimal("0.00")
    for step in range(1, horizon + 1):
        target_date = last_date + timedelta(days=step)
        if method == "damped_linear_regression":
            raw_pred = end_level + slope * _damped_step_sum(step)
            margin = base_spread * math.sqrt(_horizon_variance_growth(step, n))
        else:
            raw_pred = end_level
            margin = base_spread * math.sqrt(1.0 + step / (horizon * 2.0))

        clamped_pred = max(0.0, raw_pred)
        predicted = _money(clamped_pred)
        lower_bound = _money(clamped_pred - margin)
        upper_bound = _money(clamped_pred + margin)
        projected_total += predicted
        forecast_points.append({
            "date": target_date,
            "predicted_revenue": predicted,
            "lower_bound": lower_bound,
            "upper_bound": upper_bound,
        })

    # Classify trend direction relative to historical average to ignore negligible drift.
    threshold = max(mean_y * 0.005, 0.01)
    if slope > threshold:
        trend_direction = "up"
    elif slope < -threshold:
        trend_direction = "down"
    else:
        trend_direction = "flat"

    historical_points = [
        {
            "date": row["sale_date"],
            "actual_revenue": row["revenue"],
            "orders": row["orders"],
            "units": row["units"],
        }
        for row in daily_rows
        if row["sale_date"] >= effective_start
    ]
    projected_daily_avg = (projected_total / Decimal(horizon)).quantize(TWO_PLACES, rounding=ROUND_HALF_UP)

    return {
        "model_method": method,
        "confidence_level": CONFIDENCE_LEVEL_PCT,
        "history_days": n,
        "recorded_days": len(historical_points),
        "historical_daily_average": _money(mean_y),
        "projected_total_revenue": projected_total,
        "projected_daily_average": projected_daily_avg,
        "daily_trend_slope": _signed_money(slope),
        "trend_direction": trend_direction,
        "historical": historical_points,
        "forecast": forecast_points,
    }
