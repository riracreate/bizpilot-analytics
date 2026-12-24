import { useEffect, useRef, useState } from "react";
import {
  Activity,
  CircleAlert,
  FileUp,
  LoaderCircle,
  Minus,
  RefreshCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CsvUpload } from "./CsvUpload";

type Dataset = { id: number; name: string; currency: string };
type DatabaseReport = {
  schema_ready: boolean;
  missing_tables: string[];
  datasets: Dataset[];
};

type HistoricalDay = {
  date: string;
  actual_revenue: string;
  orders: number;
  units: number;
};

type ForecastDay = {
  date: string;
  predicted_revenue: string;
  lower_bound: string;
  upper_bound: string;
};

type ModelMethod = "damped_linear_regression" | "moving_average_baseline" | "insufficient_data";
type TrendDirection = "up" | "down" | "flat";

type ProductForecast = {
  product_id: number;
  sku: string;
  product: string;
  category: string;
  historical_revenue: string;
  projected_total_revenue: string;
  projected_daily_average: string;
  daily_trend_slope: string;
  trend_direction: TrendDirection;
  model_method: ModelMethod;
  historical: HistoricalDay[];
  forecast: ForecastDay[];
};

type SalesForecastReport = {
  dataset: Dataset | null;
  horizon_days: 7 | 30;
  model_method: ModelMethod;
  confidence_level: number;
  history_days: number;
  recorded_days: number;
  historical_daily_average: string;
  projected_total_revenue: string;
  projected_daily_average: string;
  daily_trend_slope: string;
  trend_direction: TrendDirection;
  historical: HistoricalDay[];
  forecast: ForecastDay[];
  top_product_forecasts: ProductForecast[];
};

type ChartRow = {
  date: string;
  actualValue: number | null;
  actualLabel: string | null;
  orders: number | null;
  units: number | null;
  forecastValue: number | null;
  predictedLabel: string | null;
  lowerLabel: string | null;
  upperLabel: string | null;
  confidenceRange: [number, number] | null;
};

async function request<T>(url: string, method = "GET"): Promise<T> {
  const response = await fetch(url, { method, signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : `Request failed (HTTP ${response.status}).`);
  }
  return response.json();
}

function money(value: string, currency: string) {
  return `${currency} ${value}`;
}

function signedMoney(value: string, currency: string) {
  if (value.startsWith("-")) return `-${currency} ${value.slice(1)}`;
  return `+${currency} ${value}`;
}

function compactAxis(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

function methodLabel(method: ModelMethod) {
  if (method === "damped_linear_regression") return "Damped Linear Regression";
  if (method === "moving_average_baseline") return "Moving Average Baseline";
  return "Awaiting sales history";
}

function trendLabel(direction: TrendDirection) {
  if (direction === "up") return "Upward trend";
  if (direction === "down") return "Downward trend";
  return "Steady trend";
}

type TooltipProps = {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: ChartRow }>;
  currency: string;
  confidenceLevel: number;
};

function ForecastTooltip({ active, payload, currency, confidenceLevel }: TooltipProps) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  const isHistorical = row.actualLabel !== null;
  return (
    <div className="chart-tooltip">
      <strong>{row.date}</strong>
      <small>{isHistorical ? "Recorded actual" : `Forecast (${confidenceLevel}% band)`}</small>
      {isHistorical ? (
        <>
          <div><span>Actual</span><b>{money(row.actualLabel!, currency)}</b></div>
          {row.orders !== null && <div><span>Orders</span><b>{row.orders}</b></div>}
          {row.units !== null && <div><span>Units</span><b>{row.units}</b></div>}
        </>
      ) : (
        <>
          <div><span>Predicted</span><b>{money(row.predictedLabel ?? "0.00", currency)}</b></div>
          <div><span>Upper bound</span><b>{money(row.upperLabel ?? "0.00", currency)}</b></div>
          <div><span>Lower bound</span><b>{money(row.lowerLabel ?? "0.00", currency)}</b></div>
        </>
      )}
    </div>
  );
}

// Merge historical actuals and future predictions into one chronological chart series.
// Numeric values drive Recharts SVG layout only; displayed labels come verbatim from the API.
function buildChartSeries(historical: HistoricalDay[], forecast: ForecastDay[]): ChartRow[] {
  const rows: ChartRow[] = historical.map((day, index) => {
    const isBridge = index === historical.length - 1 && forecast.length > 0;
    const actualNum = Number(day.actual_revenue);
    return {
      date: day.date,
      actualValue: actualNum,
      actualLabel: day.actual_revenue,
      orders: day.orders,
      units: day.units,
      // Connect the last actual day to the start of the dashed forecast line cleanly.
      forecastValue: isBridge ? actualNum : null,
      predictedLabel: null,
      lowerLabel: null,
      upperLabel: null,
      confidenceRange: null,
    };
  });

  for (const day of forecast) {
    rows.push({
      date: day.date,
      actualValue: null,
      actualLabel: null,
      orders: null,
      units: null,
      forecastValue: Number(day.predicted_revenue),
      predictedLabel: day.predicted_revenue,
      lowerLabel: day.lower_bound,
      upperLabel: day.upper_bound,
      confidenceRange: [Number(day.lower_bound), Number(day.upper_bound)],
    });
  }
  return rows;
}

export function SalesForecast({
  active = true,
  revision,
  selectedDatasetId,
  onSelectDataset,
  onDataChanged,
}: {
  active?: boolean;
  revision: number;
  selectedDatasetId?: number;
  onSelectDataset: (datasetId: number) => void;
  onDataChanged: (datasetId?: number) => void;
}) {
  const [database, setDatabase] = useState<DatabaseReport | null>(null);
  const [report, setReport] = useState<SalesForecastReport | null>(null);
  const [horizon, setHorizon] = useState<7 | 30>(7);
  const [selectedSeries, setSelectedSeries] = useState<string>("all");
  const [showUpload, setShowUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const currentRequest = useRef(0);
  const lastDatasetRef = useRef<number | undefined>(selectedDatasetId);

  async function load(overrideDatasetId = selectedDatasetId, activeHorizon = horizon) {
    const requestId = ++currentRequest.current;
    setBusy(true);
    setError("");
    try {
      const status = await request<DatabaseReport>("/api/database");
      if (requestId !== currentRequest.current) return;
      setDatabase(status);

      if (!status.schema_ready || status.datasets.length === 0) {
        setReport(null);
        return;
      }

      const activeDatasetId = overrideDatasetId ?? status.datasets[0]?.id;
      const query = new URLSearchParams({ horizon: String(activeHorizon) });
      if (activeDatasetId !== undefined) query.set("dataset_id", String(activeDatasetId));

      const forecastRes = await request<SalesForecastReport>(`/api/forecast/sales?${query}`);
      if (requestId !== currentRequest.current) return;

      setReport(forecastRes);
      if (forecastRes.dataset && forecastRes.dataset.id !== selectedDatasetId) {
        lastDatasetRef.current = forecastRes.dataset.id;
        onSelectDataset(forecastRes.dataset.id);
      }
    } catch (cause) {
      if (requestId !== currentRequest.current) return;
      const detail = cause instanceof Error && cause.name !== "TimeoutError" && cause.name !== "TypeError"
        ? cause.message : "Could not load sales forecast from the API. Check the local stack and refresh.";
      setError(detail);
    } finally {
      if (requestId === currentRequest.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!active) return;
    if (selectedDatasetId !== lastDatasetRef.current) {
      lastDatasetRef.current = selectedDatasetId;
      setSelectedSeries("all");
    }
    void load(selectedDatasetId, horizon);
    return () => { currentRequest.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, revision, selectedDatasetId, horizon]);

  async function handleSeed() {
    setSeeding(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ dataset: Dataset }>("/api/database/seed", "POST");
      setSelectedSeries("all");
      setNotice("Sample data loaded. Sales forecast generated from PostgreSQL history.");
      onDataChanged(result.dataset.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not seed sample data.");
    } finally {
      setSeeding(false);
    }
  }

  function handleCsvImported(datasetId: number) {
    setSelectedSeries("all");
    setNotice(`CSV imported into dataset #${datasetId}. Forecast recalculated for the new dataset.`);
    onDataChanged(datasetId);
  }

  const currency = report?.dataset?.currency ?? "USD";
  const activeProduct = selectedSeries === "all"
    ? null
    : report?.top_product_forecasts.find(item => String(item.product_id) === selectedSeries) ?? null;

  const activeHistorical = activeProduct ? activeProduct.historical : (report?.historical ?? []);
  const activeForecast = activeProduct ? activeProduct.forecast : (report?.forecast ?? []);
  const activeProjectedTotal = activeProduct ? activeProduct.projected_total_revenue : (report?.projected_total_revenue ?? "0.00");
  const activeProjectedDaily = activeProduct ? activeProduct.projected_daily_average : (report?.projected_daily_average ?? "0.00");
  const activeSlope = activeProduct ? activeProduct.daily_trend_slope : (report?.daily_trend_slope ?? "0.00");
  const activeDirection: TrendDirection = activeProduct ? activeProduct.trend_direction : (report?.trend_direction ?? "flat");
  const activeMethod: ModelMethod = activeProduct ? activeProduct.model_method : (report?.model_method ?? "insufficient_data");

  const chartData = buildChartSeries(activeHistorical, activeForecast);
  const splitDate = activeHistorical.length > 0 ? activeHistorical[activeHistorical.length - 1].date : undefined;

  return (
    <div className="analytics-page" aria-busy={busy || seeding}>
      <div className="heading flex flex-wrap items-center justify-between gap-4">
        <div>
          <small>Phase 05 / ML &amp; Forecasting</small>
          <h1>Sales forecast</h1>
          <p className="page-subtitle">
            Fast server-side revenue projections with prediction bounds and top-product forecasts.
          </p>
        </div>
        <div className="database-actions">
          <button
            className="secondary"
            type="button"
            disabled={busy || seeding || uploading}
            onClick={() => { setNotice(""); void load(selectedDatasetId, horizon); }}
          >
            <RefreshCw size={15} className={busy ? "animate-spin" : ""} />Refresh
          </button>
          <button
            className="action"
            type="button"
            disabled={seeding}
            onClick={() => setShowUpload(open => !open)}
          >
            {showUpload ? <X size={16} /> : <FileUp size={16} />}
            {showUpload ? "Close CSV upload" : "Upload CSV"}
          </button>
        </div>
      </div>

      {showUpload && (
        <div className="analytics-upload-drawer">
          <CsvUpload
            disabled={busy || seeding}
            onBusyChange={setUploading}
            onImported={handleCsvImported}
          />
        </div>
      )}

      {notice && <p className="healthy analytics-notice" role="status"><i />{notice}</p>}
      {error && <div className="problem" role="alert"><CircleAlert size={18} />{error}</div>}

      {database && (!database.schema_ready || database.datasets.length === 0) ? (
        <section className="panel analytics-empty-card">
          <div className="empty-state">
            <strong>
              {!database.schema_ready
                ? "Your database is connected, but no sales tables exist yet."
                : "No sales datasets are available to forecast yet."}
            </strong>
            <p>
              Upload a sales CSV or seed the fictional sample dataset to project future 7-day and 30-day revenue.
            </p>
            <div className="database-actions mt-4">
              <button className="action" type="button" disabled={seeding || uploading} onClick={() => void handleSeed()}>
                {seeding ? <LoaderCircle size={15} className="animate-spin" /> : null}
                Seed sample data
              </button>
              <button className="secondary" type="button" onClick={() => setShowUpload(true)}>
                <FileUp size={15} />Upload a CSV
              </button>
            </div>
          </div>
        </section>
      ) : (
        <>
          {/* Forecast Controls Toolbar */}
          <section className="analytics-toolbar" aria-label="Forecast controls">
            <div className="toolbar-group">
              <label className="filter-field dataset-field">
                <span>Dataset</span>
                <select
                  value={report?.dataset?.id ?? selectedDatasetId ?? ""}
                  disabled={busy || uploading || !database?.datasets.length}
                  onChange={event => {
                    setNotice("");
                    onSelectDataset(Number(event.target.value));
                  }}
                >
                  {(database?.datasets ?? []).map(dataset => (
                    <option key={dataset.id} value={dataset.id}>
                      {dataset.name} ({dataset.currency})
                    </option>
                  ))}
                </select>
              </label>

              <label className="filter-field">
                <span>Forecast horizon</span>
                <select
                  aria-label="Forecast horizon"
                  value={horizon}
                  disabled={busy || uploading}
                  onChange={event => setHorizon(Number(event.target.value) as 7 | 30)}
                >
                  <option value={7}>Next 7 days</option>
                  <option value={30}>Next 30 days</option>
                </select>
              </label>

              <label className="filter-field">
                <span>Target series</span>
                <select
                  aria-label="Forecast target series"
                  value={selectedSeries}
                  disabled={busy || uploading || !report}
                  onChange={event => setSelectedSeries(event.target.value)}
                >
                  <option value="all">All sales (overall)</option>
                  {(report?.top_product_forecasts ?? []).map((item, idx) => (
                    <option key={item.product_id} value={String(item.product_id)}>
                      #{idx + 1} {item.product}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="toolbar-meta">
              {report ? (
                <span className="data-note">
                  Model: <strong>{methodLabel(activeMethod)}</strong> ·{" "}
                  <strong>{report.confidence_level}%</strong> prediction band ·{" "}
                  calibrated on <strong>{report.history_days}</strong> calendar{" "}
                  {report.history_days === 1 ? "day" : "days"} ({report.recorded_days} with sales)
                </span>
              ) : busy ? (
                <span className="loading"><LoaderCircle size={14} className="animate-spin" />Computing forecast…</span>
              ) : null}
            </div>
          </section>

          {/* Top 3 Forecast KPI Cards */}
          <section className="kpi-grid" aria-label="Forecast metrics">
            {/* Projected Total Revenue: sum of daily predicted revenues across the 7-day or 30-day horizon */}
            <article className="kpi-card">
              <div className="kpi-head">
                <span>Projected {horizon}-Day Revenue</span>
                <span className="kpi-icon kpi-icon-purple"><Sparkles size={18} /></span>
              </div>
              <strong className="kpi-value">
                {report ? money(activeProjectedTotal, currency) : "—"}
              </strong>
              <p className="kpi-caption">
                {activeProduct ? `${activeProduct.product} · ` : "All sales · "}
                Sum of predicted daily revenue
              </p>
            </article>

            {/* Projected Daily Average: expected revenue per calendar day over the selected horizon */}
            <article className="kpi-card">
              <div className="kpi-head">
                <span>Projected Daily Average</span>
                <span className="kpi-icon kpi-icon-blue"><Activity size={18} /></span>
              </div>
              <strong className="kpi-value">
                {report ? `${money(activeProjectedDaily, currency)}/d` : "—"}
              </strong>
              <p className="kpi-caption">
                {activeProduct
                  ? `Historical total: ${money(activeProduct.historical_revenue, currency)}`
                  : report ? `Historical daily avg: ${money(report.historical_daily_average, currency)}/d` : "Daily run rate"}
              </p>
            </article>

            {/* Detected Trend: estimated daily slope from OLS linear fit */}
            <article className="kpi-card">
              <div className="kpi-head">
                <span>Detected Trend</span>
                <span className={`kpi-icon ${activeDirection === "down" ? "kpi-icon-rose" : "kpi-icon-teal"}`}>
                  {activeDirection === "up" ? <TrendingUp size={18} />
                    : activeDirection === "down" ? <TrendingDown size={18} />
                      : <Minus size={18} />}
                </span>
              </div>
              <strong className="kpi-value">
                {report ? trendLabel(activeDirection) : "—"}
              </strong>
              <p className="kpi-caption">
                {report
                  ? `Estimated slope: ${signedMoney(activeSlope, currency)} / day (damped)`
                  : "Calibrating trend"}
              </p>
            </article>
          </section>

          {report && report.historical.length === 0 ? (
            <section className="panel analytics-empty-card">
              <div className="empty-state">
                <strong>This dataset has no sales rows yet.</strong>
                <p>Import a sales CSV to generate a 7-day or 30-day revenue forecast.</p>
              </div>
            </section>
          ) : (
            <>
              {/* Actual vs Forecast Line Chart + Confidence Interval Band */}
              <section className="chart-card chart-card-wide" aria-labelledby="forecast-chart-title">
                <div className="chart-header">
                  <div>
                    <h2 id="forecast-chart-title">
                      {activeProduct ? `${activeProduct.product} — ` : "Overall "}
                      actual vs. {horizon}-day forecast
                    </h2>
                    <p className="data-note">
                      Solid blue shows recorded daily sales; dashed purple projects future revenue with an{" "}
                      {report?.confidence_level ?? 80}% confidence band.
                    </p>
                  </div>
                  <div className="forecast-legend-row">
                    {activeProduct && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setSelectedSeries("all")}
                      >
                        View all sales
                      </button>
                    )}
                    <div className="chart-inline-legend" aria-hidden="true">
                      <span><i className="swatch-actual" />Actual</span>
                      <span><i className="swatch-forecast" />Forecast</span>
                      <span><i className="swatch-band" />{report?.confidence_level ?? 80}% band</span>
                    </div>
                  </div>
                </div>

                <div className="chart-box">
                  <ResponsiveContainer width="100%" height={320}>
                    <ComposedChart data={chartData} margin={{ top: 12, right: 22, left: 4, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e6ecf5" vertical={false} />
                      <XAxis
                        dataKey="date"
                        minTickGap={26}
                        tick={{ fill: "#53617b", fontSize: 12 }}
                        tickLine={false}
                        axisLine={{ stroke: "#dce3ed" }}
                      />
                      <YAxis
                        tickFormatter={compactAxis}
                        tick={{ fill: "#53617b", fontSize: 12 }}
                        tickLine={false}
                        axisLine={false}
                        width={56}
                      />
                      <Tooltip
                        content={(props) => (
                          <ForecastTooltip
                            {...props}
                            currency={currency}
                            confidenceLevel={report?.confidence_level ?? 80}
                          />
                        )}
                      />
                      {splitDate && (
                        <ReferenceLine
                          x={splitDate}
                          stroke="#94a3b8"
                          strokeDasharray="3 3"
                          label={{ value: "Forecast →", position: "insideTopRight", fill: "#64748b", fontSize: 11 }}
                        />
                      )}
                      <Area
                        type="monotone"
                        dataKey="confidenceRange"
                        name="Confidence interval"
                        fill="#7c3aed"
                        fillOpacity={0.14}
                        stroke="none"
                        isAnimationActive={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="actualValue"
                        name="Actual sales"
                        stroke="#214ce4"
                        strokeWidth={2.5}
                        connectNulls={false}
                        dot={horizon === 7 ? { r: 4, fill: "#214ce4", stroke: "#ffffff", strokeWidth: 2 } : { r: 2.5, fill: "#214ce4" }}
                        activeDot={{ r: 6, fill: "#214ce4", stroke: "#dce6ff", strokeWidth: 4 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="forecastValue"
                        name="Forecasted sales"
                        stroke="#7c3aed"
                        strokeWidth={2.5}
                        strokeDasharray="6 4"
                        connectNulls={false}
                        dot={horizon === 7 ? { r: 3.5, fill: "#7c3aed", stroke: "#ffffff", strokeWidth: 2 } : false}
                        activeDot={{ r: 6, fill: "#7c3aed", stroke: "#ede9fe", strokeWidth: 4 }}
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>

                <p className="data-note mt-3">
                  Method note: Closed-form linear regression estimates the daily trend from calendar-aligned
                  history, shrinks noisy short-history slopes toward the mean, and applies a damping factor (0.85)
                  so 30-day forecasts taper smoothly. Bounds use in-sample residual error clamped at zero.
                </p>
              </section>

              {/* Top 3 Product Forecasts */}
              {report && report.top_product_forecasts.length > 0 && (
                <section className="chart-card" aria-labelledby="product-forecasts-title">
                  <div className="chart-header">
                    <div>
                      <h2 id="product-forecasts-title">Top 3 product forecasts ({horizon} days)</h2>
                      <p className="data-note">
                        Click a product card to inspect its individual actual vs. predicted chart above.
                      </p>
                    </div>
                  </div>
                  <div className="product-forecast-grid">
                    {report.top_product_forecasts.map((item, idx) => {
                      const isSelected = selectedSeries === String(item.product_id);
                      return (
                        <button
                          key={item.product_id}
                          type="button"
                          className={`product-forecast-card ${isSelected ? "is-selected" : ""}`}
                          aria-pressed={isSelected}
                          onClick={() => setSelectedSeries(isSelected ? "all" : String(item.product_id))}
                        >
                          <div className="pf-top">
                            <span className="pf-rank">#{idx + 1} · {item.category}</span>
                            <span className={`pf-trend pf-trend-${item.trend_direction}`}>
                              {item.trend_direction === "up" ? <TrendingUp size={13} />
                                : item.trend_direction === "down" ? <TrendingDown size={13} />
                                  : <Minus size={13} />}
                              {item.trend_direction === "up" ? "Rising"
                                : item.trend_direction === "down" ? "Softening" : "Steady"}
                            </span>
                          </div>
                          <strong>{item.product}</strong>
                          <div className="pf-metric">
                            <span>Projected {horizon}d</span>
                            <b>{money(item.projected_total_revenue, currency)}</b>
                          </div>
                          <div className="pf-sub">
                            <span>{money(item.projected_daily_average, currency)}/day avg</span>
                            <span>Actual: {money(item.historical_revenue, currency)}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
