import { ReactNode, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  CircleAlert,
  Database,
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
import { AnimatedValue } from "./AnimatedValue";
import { CsvUpload } from "./CsvUpload";
import { Page, RoamFrame, SystemHealth } from "./RoamFrame";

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
  return "Awaiting history";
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
  page,
  onSelectPage,
  health,
  alertBanner,
}: {
  active?: boolean;
  revision: number;
  selectedDatasetId?: number;
  onSelectDataset: (datasetId: number) => void;
  onDataChanged: (datasetId?: number) => void;
  page: Page;
  onSelectPage: (page: Page) => void;
  health: SystemHealth;
  alertBanner?: ReactNode;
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
      setNotice("Sample data loaded. Sales forecast generated.");
      onDataChanged(result.dataset.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not seed sample data.");
    } finally {
      setSeeding(false);
    }
  }

  function handleCsvImported(datasetId: number) {
    setSelectedSeries("all");
    setShowUpload(false);
    setNotice(`CSV imported into dataset #${datasetId}. Forecast recalculated.`);
    onDataChanged(datasetId);
  }

  const currency = report?.dataset?.currency ?? "USD";
  const isEmptyDb = Boolean(database && (!database.schema_ready || database.datasets.length === 0));
  const activeProduct = selectedSeries === "all"
    ? null
    : report?.top_product_forecasts.find(item => String(item.product_id) === selectedSeries) ?? null;

  const activeHistorical = activeProduct ? activeProduct.historical : (report?.historical ?? []);
  const activeForecast = activeProduct ? activeProduct.forecast : (report?.forecast ?? []);
  const activeProjectedTotal = activeProduct ? activeProduct.projected_total_revenue : (report?.projected_total_revenue ?? null);
  const activeProjectedDaily = activeProduct ? activeProduct.projected_daily_average : (report?.projected_daily_average ?? null);
  const activeSlope = activeProduct ? activeProduct.daily_trend_slope : (report?.daily_trend_slope ?? "0.00");
  const activeDirection: TrendDirection = activeProduct ? activeProduct.trend_direction : (report?.trend_direction ?? "flat");
  const activeMethod: ModelMethod = activeProduct ? activeProduct.model_method : (report?.model_method ?? "insufficient_data");

  const chartData = buildChartSeries(activeHistorical, activeForecast);
  const splitDate = activeHistorical.length > 0 ? activeHistorical[activeHistorical.length - 1].date : undefined;

  const leftStage = (
    <div className="stage-stack view-stage" aria-busy={busy || seeding}>
      {alertBanner}
      {error && <div className="problem-dark" role="alert"><CircleAlert size={17} />{error}</div>}
      {notice && <div className="notice-dark reveal-card" role="status"><i />{notice}</div>}

      <div className="stage-heading-row">
        <div>
          <h1 className="stage-title">Sales forecast</h1>
          <p className="stage-sub">
            {methodLabel(activeMethod)} · {report?.confidence_level ?? 80}% prediction interval
          </p>
        </div>
        <div className="stage-pills-inline">
          <label className="glass-select-wrap" aria-label="Forecast horizon">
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
          {activeProduct && (
            <button
              type="button"
              className="amber-pill-btn"
              onClick={() => setSelectedSeries("all")}
            >
              View all sales
            </button>
          )}
        </div>
      </div>

      {isEmptyDb ? (
        <section className="callout-white reveal-card">
          <div className="callout-top">
            <div>
              <h2>No sales history to forecast</h2>
              <p className="callout-sub">Seed sample data or import a CSV to predict 7-day and 30-day revenue.</p>
            </div>
            <span className="status-mint"><i />Ready</span>
          </div>
          <div className="database-actions mt-4">
            <button className="dark-pill-btn" type="button" disabled={seeding} onClick={() => void handleSeed()}>
              {seeding ? <LoaderCircle size={14} className="animate-spin" /> : null}
              Seed sample data
            </button>
            <button className="stone-pill-btn" type="button" onClick={() => setShowUpload(true)}>
              <FileUp size={14} />Upload CSV
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Floating Crisp-White Forecast Callout Card */}
          <section className="callout-white stagger-1" aria-label="Forecast KPIs">
            <div className="callout-top">
              <div>
                <h2 className="callout-title">
                  {activeProduct ? `${activeProduct.product} (${activeProduct.category})` : (report?.dataset?.name ?? "Overall sales")}
                </h2>
                <p className="callout-sub">
                  Calibrated on {report?.history_days ?? 0} calendar days · {horizon}-day projection
                </p>
              </div>
              <span className="status-mint"><i />{report?.confidence_level ?? 80}% Band</span>
            </div>

            <div className="callout-kpi-row">
              <div className="kpi-pill-block">
                <span className="kpi-micro-label">Projected {horizon}d</span>
                <div className="kpi-pill kpi-pill-amber">
                  <Sparkles size={14} />
                  <strong>
                    <AnimatedValue value={report ? activeProjectedTotal : null} prefix={`${currency} `} />
                  </strong>
                </div>
              </div>

              <div className="kpi-pill-block">
                <span className="kpi-micro-label">Daily average</span>
                <div className="kpi-pill kpi-pill-stone">
                  <Activity size={14} />
                  <strong>
                    <AnimatedValue value={report ? activeProjectedDaily : null} prefix={`${currency} `} suffix="/d" />
                  </strong>
                </div>
              </div>

              <div className="kpi-pill-block">
                <span className="kpi-micro-label">Trend slope</span>
                <div className="kpi-pill kpi-pill-stone">
                  {activeDirection === "up" ? <TrendingUp size={14} />
                    : activeDirection === "down" ? <TrendingDown size={14} />
                      : <Minus size={14} />}
                  <strong>{signedMoney(activeSlope, currency)}/d</strong>
                </div>
              </div>
            </div>
          </section>

          {/* Glowing Amber Actual → Dashed White Forecast ComposedChart (echoing Roam's map route!) */}
          <section className="stage-glass-card stagger-2" aria-labelledby="forecast-chart-title">
            <div className="glass-card-head">
              <div>
                <h2 id="forecast-chart-title">
                  {activeProduct ? `${activeProduct.product} — ` : "Overall "}
                  actual vs. {horizon}-day forecast
                </h2>
                <p>Solid amber shows actual sales; dashed white projects future revenue inside the 80% band</p>
              </div>
              <div className="dark-inline-legend" aria-hidden="true">
                <span><i className="sw-actual" />Actual</span>
                <span><i className="sw-forecast" />Forecast</span>
                <span><i className="sw-band" />80% band</span>
              </div>
            </div>

            <div className="chart-box">
              <ResponsiveContainer width="100%" height={305}>
                <ComposedChart data={chartData} margin={{ top: 14, right: 20, left: -4, bottom: 6 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" vertical={false} />
                  <XAxis
                    dataKey="date"
                    minTickGap={26}
                    tick={{ fill: "#9ca3a0", fontSize: 11.5 }}
                    tickLine={false}
                    axisLine={{ stroke: "rgba(255,255,255,0.12)" }}
                  />
                  <YAxis
                    tickFormatter={compactAxis}
                    tick={{ fill: "#9ca3a0", fontSize: 11.5 }}
                    tickLine={false}
                    axisLine={false}
                    width={50}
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
                      stroke="rgba(245,183,59,0.55)"
                      strokeDasharray="3 3"
                      label={{ value: "Forecast →", position: "insideTopRight", fill: "#F5B73B", fontSize: 11 }}
                    />
                  )}
                  <Area
                    type="monotone"
                    dataKey="confidenceRange"
                    name="Confidence interval"
                    fill="#F5B73B"
                    fillOpacity={0.18}
                    stroke="none"
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="actualValue"
                    name="Actual sales"
                    stroke="#F5B73B"
                    strokeWidth={3}
                    connectNulls={false}
                    dot={horizon === 7 ? { r: 4.5, fill: "#F5B73B", stroke: "#181b1c", strokeWidth: 2 } : { r: 2.5, fill: "#F5B73B" }}
                    activeDot={{ r: 6.5, fill: "#F5B73B", stroke: "#ffffff", strokeWidth: 3 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="forecastValue"
                    name="Forecasted sales"
                    stroke="#FFFFFF"
                    strokeWidth={2.6}
                    strokeDasharray="6 4"
                    connectNulls={false}
                    dot={horizon === 7 ? { r: 3.5, fill: "#FFFFFF", stroke: "#F5B73B", strokeWidth: 2 } : false}
                    activeDot={{ r: 6.5, fill: "#FFFFFF", stroke: "#F5B73B", strokeWidth: 3 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <p className="glass-footnote">
              Closed-form linear regression shrinks noisy short-history slopes toward the mean and applies
              exponential damping (0.85) so 30-day projections taper smoothly. Lower bounds clamp at 0.00.
            </p>
          </section>
        </>
      )}
    </div>
  );

  const rightPanel = (
    <div className="panel-stack view-stage">
      <div className="panel-topbar">
        <label className="white-pill-select" aria-label="Select dataset">
          <Database size={15} />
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

        <button
          type="button"
          className="white-circle-btn"
          title="Upload CSV"
          aria-label="Upload CSV"
          onClick={() => setShowUpload(open => !open)}
        >
          {showUpload ? <X size={16} /> : <FileUp size={16} />}
        </button>

        <button
          type="button"
          className="dark-circle-btn"
          title="Ask AI about this forecast"
          aria-label="Ask AI about this forecast"
          onClick={() => onSelectPage("ai")}
        >
          <ArrowUpRight size={16} />
        </button>
      </div>

      {showUpload && (
        <div className="panel-white-card reveal-card">
          <CsvUpload
            disabled={busy || seeding}
            onBusyChange={setUploading}
            onImported={handleCsvImported}
          />
        </div>
      )}

      <div className="panel-entity-head">
        <div>
          <h2 className="panel-title">Forecast model</h2>
          <div className="entity-badges">
            <span className="amber-id-pill">Next {horizon} days · {currency}</span>
            <button
              type="button"
              className="reset-chip"
              disabled={busy}
              onClick={() => void load(selectedDatasetId, horizon)}
            >
              <RefreshCw size={11} className={busy ? "animate-spin" : ""} />Recalculate
            </button>
          </div>
        </div>
      </div>

      {/* Crisp White Run-Rate Comparison Card (mirroring Roam's "Last ride" card) */}
      <section className="panel-white-card stagger-2">
        <div className="white-card-top">
          <span className="white-card-label">Run-rate shift</span>
          <span className="time-pill">
            {report ? `${report.history_days}d window` : "—"}
          </span>
        </div>

        <div className="timeline-track mt-3" aria-hidden="true">
          <span className="tl-dot" />
          <span className="tl-line" />
          <span className="tl-badge">
            {activeDirection === "up" ? <TrendingUp size={13} />
              : activeDirection === "down" ? <TrendingDown size={13} />
                : <Minus size={13} />}
          </span>
          <span className="tl-line" />
          <span className="tl-dot" />
        </div>

        <div className="runrate-endpoints">
          <div>
            <small>Historical avg</small>
            <strong>{report ? `${money(report.historical_daily_average, currency)}/d` : "—"}</strong>
          </div>
          <div className="text-right">
            <small>Projected avg</small>
            <strong>{report && activeProjectedDaily ? `${money(activeProjectedDaily, currency)}/d` : "—"}</strong>
          </div>
        </div>
      </section>

      {/* Stacked Matte Charcoal Cards — Interactive Top 3 Product Forecasts */}
      <div className="journeys-header">
        <div className="journeys-title">
          <h3>Top 3 product forecasts</h3>
          <span>{report?.top_product_forecasts.length ?? 0}</span>
        </div>
        {activeProduct && (
          <button type="button" className="view-all-pill" onClick={() => setSelectedSeries("all")}>
            View all
          </button>
        )}
      </div>

      <div className="charcoal-stack">
        {(report?.top_product_forecasts ?? []).map((item, idx) => {
          const isSelected = selectedSeries === String(item.product_id);
          return (
            <button
              key={item.product_id}
              type="button"
              className={`charcoal-card stagger-3 ${isSelected ? "is-selected" : ""}`}
              aria-pressed={isSelected}
              onClick={() => setSelectedSeries(isSelected ? "all" : String(item.product_id))}
            >
              <div className="cc-left">
                <span className="cc-rank">#{idx + 1}</span>
                <span className="cc-cat">{item.category}</span>
              </div>
              <div className="cc-right">
                <div className="cc-top-row">
                  <span className="cc-meta">{horizon}d proj</span>
                  <span className={`cc-trend-pill is-${item.trend_direction}`}>
                    {item.trend_direction === "up" ? "Rising"
                      : item.trend_direction === "down" ? "Softening" : "Steady"}
                  </span>
                  <strong className="cc-money">{money(item.projected_total_revenue, currency)}</strong>
                </div>
                <div className="cc-timeline" aria-hidden="true">
                  <i className="cc-dot" />
                  <span className="cc-bar" />
                  <span className="cc-icon">
                    {item.trend_direction === "up" ? <TrendingUp size={11} />
                      : item.trend_direction === "down" ? <TrendingDown size={11} />
                        : <Minus size={11} />}
                  </span>
                  <span className="cc-bar" />
                  <i className="cc-dot" />
                </div>
                <div className="cc-bottom-row">
                  <strong>{item.product}</strong>
                  <span>Actual {money(item.historical_revenue, currency)}</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <RoamFrame
      page={page}
      onSelectPage={onSelectPage}
      health={health}
      left={leftStage}
      right={rightPanel}
    />
  );
}
