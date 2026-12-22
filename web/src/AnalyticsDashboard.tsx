import { useEffect, useRef, useState } from "react";
import {
  Calendar,
  CircleAlert,
  DollarSign,
  FileUp,
  LoaderCircle,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShoppingBag,
  X,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  Pie,
  PieChart,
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

// Summary KPIs returned by GET /api/analytics/summary (all math runs on the server).
type AnalyticsSummary = {
  dataset: Dataset | null;
  start_date: string | null;
  end_date: string | null;
  min_date: string | null;
  max_date: string | null;
  total_revenue: string;
  total_orders: number;
  total_units: number;
  average_order_value: string;
};

type TrendPoint = { period: string; revenue: string; orders: number; units: number };
type RevenueTrendReport = {
  dataset: Dataset | null;
  granularity: "daily" | "monthly";
  points: TrendPoint[];
};

type TopProduct = {
  product_id: number;
  sku: string;
  product: string;
  category: string;
  orders: number;
  units: number;
  revenue: string;
};
type TopProductsReport = {
  dataset: Dataset | null;
  limit: number;
  products: TopProduct[];
};

type CategoryRevenue = {
  category: string;
  orders: number;
  units: number;
  revenue: string;
  revenue_share_pct: string;
};
type CategoryBreakdownReport = {
  dataset: Dataset | null;
  categories: CategoryRevenue[];
};

const CATEGORY_COLORS = ["#214ce4", "#0d9488", "#7c3aed", "#d97706", "#db2777", "#475569"];

async function request<T>(url: string, method = "GET"): Promise<T> {
  const response = await fetch(url, { method, signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : `Request failed (HTTP ${response.status}).`);
  }
  return response.json();
}

// Keep exact decimal strings from FastAPI when displaying currency amounts.
function money(value: string, currency: string) {
  return `${currency} ${value}`;
}

function compactAxis(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

type TooltipEntry<T> = { payload?: T };
type CustomTooltipProps<T> = { active?: boolean; payload?: ReadonlyArray<TooltipEntry<T>> };

function TrendTooltip({ active, payload, currency }: CustomTooltipProps<TrendPoint> & { currency: string }) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div className="chart-tooltip">
      <strong>{point.period}</strong>
      <div><span>Revenue</span><b>{money(point.revenue, currency)}</b></div>
      <div><span>Orders</span><b>{point.orders}</b></div>
      <div><span>Units</span><b>{point.units}</b></div>
    </div>
  );
}

function ProductTooltip({ active, payload, currency }: CustomTooltipProps<TopProduct> & { currency: string }) {
  const item = payload?.[0]?.payload;
  if (!active || !item) return null;
  return (
    <div className="chart-tooltip">
      <strong>{item.product}</strong>
      <small>{item.category} · {item.sku}</small>
      <div><span>Revenue</span><b>{money(item.revenue, currency)}</b></div>
      <div><span>Orders</span><b>{item.orders}</b></div>
      <div><span>Units</span><b>{item.units}</b></div>
    </div>
  );
}

function CategoryTooltip({ active, payload, currency }: CustomTooltipProps<CategoryRevenue> & { currency: string }) {
  const item = payload?.[0]?.payload;
  if (!active || !item) return null;
  return (
    <div className="chart-tooltip">
      <strong>{item.category}</strong>
      <div><span>Revenue</span><b>{money(item.revenue, currency)}</b></div>
      <div><span>Share</span><b>{item.revenue_share_pct}%</b></div>
      <div><span>Orders</span><b>{item.orders}</b></div>
    </div>
  );
}

export function AnalyticsDashboard({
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
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [trend, setTrend] = useState<RevenueTrendReport | null>(null);
  const [topProducts, setTopProducts] = useState<TopProductsReport | null>(null);
  const [categories, setCategories] = useState<CategoryBreakdownReport | null>(null);

  const [granularity, setGranularity] = useState<"daily" | "monthly">("daily");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [showUpload, setShowUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trendBusy, setTrendBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const currentRequest = useRef(0);
  const trendRequest = useRef(0);
  const lastDatasetRef = useRef<number | undefined>(selectedDatasetId);

  const dateRangeInvalid = Boolean(startDate && endDate && startDate > endDate);

  function buildParams(datasetId?: number) {
    const query = new URLSearchParams();
    if (datasetId !== undefined) query.set("dataset_id", String(datasetId));
    if (startDate) query.set("start_date", startDate);
    if (endDate) query.set("end_date", endDate);
    return query;
  }

  async function loadAll(overrideDatasetId = selectedDatasetId, activeGranularity = granularity) {
    if (startDate && endDate && startDate > endDate) return;
    const requestId = ++currentRequest.current;
    const trendId = ++trendRequest.current;
    setBusy(true);
    setError("");
    try {
      const status = await request<DatabaseReport>("/api/database");
      if (requestId !== currentRequest.current) return;
      setDatabase(status);

      if (!status.schema_ready || status.datasets.length === 0) {
        setSummary(null);
        setTrend(null);
        setTopProducts(null);
        setCategories(null);
        return;
      }

      const activeDatasetId = overrideDatasetId ?? status.datasets[0]?.id;
      const baseQuery = buildParams(activeDatasetId);
      const trendQuery = new URLSearchParams(baseQuery);
      trendQuery.set("granularity", activeGranularity);

      // Fetch in two pairs so concurrent requests stay well within local PGlite's 4-connection limit.
      const [summaryRes, trendRes] = await Promise.all([
        request<AnalyticsSummary>(`/api/analytics/summary?${baseQuery}`),
        request<RevenueTrendReport>(`/api/analytics/revenue-trend?${trendQuery}`),
      ]);
      if (requestId !== currentRequest.current || trendId !== trendRequest.current) return;
      const [productsRes, categoryRes] = await Promise.all([
        request<TopProductsReport>(`/api/analytics/top-products?${baseQuery}`),
        request<CategoryBreakdownReport>(`/api/analytics/category-breakdown?${baseQuery}`),
      ]);
      if (requestId !== currentRequest.current || trendId !== trendRequest.current) return;

      setSummary(summaryRes);
      setTrend(trendRes);
      setTopProducts(productsRes);
      setCategories(categoryRes);
      if (summaryRes.dataset && summaryRes.dataset.id !== selectedDatasetId) {
        lastDatasetRef.current = summaryRes.dataset.id;
        onSelectDataset(summaryRes.dataset.id);
      }
    } catch (cause) {
      if (requestId !== currentRequest.current) return;
      const detail = cause instanceof Error && cause.name !== "TimeoutError" && cause.name !== "TypeError"
        ? cause.message : "Could not load analytics from the API. Check the local stack and refresh.";
      setError(detail);
    } finally {
      if (requestId === currentRequest.current) setBusy(false);
    }
  }

  // Reload all analytics when visible and whenever data, dataset, or date filters change.
  useEffect(() => {
    if (!active) return;
    if (selectedDatasetId !== lastDatasetRef.current) {
      lastDatasetRef.current = selectedDatasetId;
      if (startDate || endDate) {
        setStartDate("");
        setEndDate("");
        return;
      }
    }
    void loadAll(selectedDatasetId, granularity);
    return () => { currentRequest.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, revision, selectedDatasetId, startDate, endDate]);

  // Toggle Daily/Monthly granularity without flickering the other charts or KPI cards.
  async function handleGranularityChange(next: "daily" | "monthly") {
    if (next === granularity) return;
    setGranularity(next);
    if (!summary?.dataset || dateRangeInvalid) return;
    const requestId = ++trendRequest.current;
    setTrendBusy(true);
    try {
      const query = buildParams(summary.dataset.id);
      query.set("granularity", next);
      const trendRes = await request<RevenueTrendReport>(`/api/analytics/revenue-trend?${query}`);
      if (requestId !== trendRequest.current) return;
      setTrend(trendRes);
    } catch (cause) {
      if (requestId !== trendRequest.current) return;
      setError(cause instanceof Error ? cause.message : "Could not update revenue trend.");
    } finally {
      if (requestId === trendRequest.current) setTrendBusy(false);
    }
  }

  async function handleSeed() {
    setSeeding(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ dataset: Dataset }>("/api/database/seed", "POST");
      setStartDate("");
      setEndDate("");
      setNotice("Sample data loaded. Analytics updated from PostgreSQL.");
      onDataChanged(result.dataset.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not seed sample data.");
    } finally {
      setSeeding(false);
    }
  }

  function handleCsvImported(datasetId: number) {
    setStartDate("");
    setEndDate("");
    setNotice(`CSV imported into dataset #${datasetId}. Dashboard updated with the new data.`);
    onDataChanged(datasetId);
  }

  const currency = summary?.dataset?.currency ?? "USD";
  const hasFilter = Boolean(startDate || endDate);

  // Numeric conversion is strictly for Recharts SVG positioning; displayed figures stay exact API strings.
  const trendData = (trend?.points ?? []).map(point => ({
    ...point,
    revenueValue: Number(point.revenue),
  }));
  const productData = (topProducts?.products ?? []).map(item => ({
    ...item,
    revenueValue: Number(item.revenue),
  }));
  const categoryData = (categories?.categories ?? []).map((item, index) => ({
    ...item,
    revenueValue: Number(item.revenue),
    fill: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
  }));

  return (
    <div className="analytics-page" aria-busy={busy || seeding}>
      <div className="heading flex flex-wrap items-center justify-between gap-4">
        <div>
          <small>Phase 04 / Analytics Dashboard</small>
          <h1>Sales analytics</h1>
          <p className="page-subtitle">
            Server-aggregated KPIs and visual breakdowns powered by FastAPI and PostgreSQL.
          </p>
        </div>
        <div className="database-actions">
          <button
            className="secondary"
            type="button"
            disabled={busy || seeding || uploading}
            onClick={() => { setNotice(""); void loadAll(selectedDatasetId, granularity); }}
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
                : "Your sales tables are ready, with no datasets imported yet."}
            </strong>
            <p>
              Import a CSV file or seed the fictional sample dataset to populate KPIs, revenue trends,
              top products, and category breakdowns.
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
          {/* Filter toolbar: Dataset selector + optional inclusive date range */}
          <section className="analytics-toolbar" aria-label="Dashboard filters">
            <div className="toolbar-group">
              <label className="filter-field dataset-field">
                <span>Dataset</span>
                <select
                  value={summary?.dataset?.id ?? selectedDatasetId ?? ""}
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
                <span><Calendar size={12} /> From date</span>
                <input
                  type="date"
                  value={startDate}
                  min={summary?.min_date ?? undefined}
                  max={endDate || summary?.max_date || undefined}
                  disabled={busy || uploading}
                  onChange={event => { setNotice(""); setStartDate(event.target.value); }}
                />
              </label>

              <label className="filter-field">
                <span><Calendar size={12} /> To date</span>
                <input
                  type="date"
                  value={endDate}
                  min={startDate || summary?.min_date || undefined}
                  max={summary?.max_date ?? undefined}
                  disabled={busy || uploading}
                  onChange={event => { setNotice(""); setEndDate(event.target.value); }}
                />
              </label>

              {hasFilter && (
                <button
                  className="secondary reset-dates"
                  type="button"
                  disabled={busy}
                  onClick={() => { setStartDate(""); setEndDate(""); }}
                >
                  <RotateCcw size={14} />Reset dates
                </button>
              )}
            </div>

            <div className="toolbar-meta">
              {dateRangeInvalid ? (
                <span className="error">Start date cannot be after end date.</span>
              ) : summary?.min_date && summary?.max_date ? (
                <span className="data-note">
                  Available range: <strong>{summary.min_date}</strong> to <strong>{summary.max_date}</strong>
                  {hasFilter ? " · Filter active" : " · Showing all dates"}
                </span>
              ) : busy ? (
                <span className="loading"><LoaderCircle size={14} className="animate-spin" />Loading analytics…</span>
              ) : null}
            </div>
          </section>

          {/* Top KPI Metric Cards */}
          <section className="kpi-grid" aria-label="Key performance metrics">
            {/* Total Revenue: sum of stored line revenues across matching sales */}
            <article className="kpi-card">
              <div className="kpi-head">
                <span>Total Revenue</span>
                <span className="kpi-icon kpi-icon-blue"><DollarSign size={18} /></span>
              </div>
              <strong className="kpi-value">
                {summary ? money(summary.total_revenue, currency) : "—"}
              </strong>
              <p className="kpi-caption">
                Gross revenue across matching sales
                {summary ? ` · ${summary.total_units} units sold` : ""}
              </p>
            </article>

            {/* Total Orders: count of sales transactions matching the active filter */}
            <article className="kpi-card">
              <div className="kpi-head">
                <span>Total Orders</span>
                <span className="kpi-icon kpi-icon-teal"><ShoppingBag size={18} /></span>
              </div>
              <strong className="kpi-value">
                {summary ? summary.total_orders.toLocaleString() : "—"}
              </strong>
              <p className="kpi-caption">Recorded sales rows in selected range</p>
            </article>

            {/* Average Order Value (AOV): total_revenue / total_orders rounded to 2 decimals on server */}
            <article className="kpi-card">
              <div className="kpi-head">
                <span>Average Order Value</span>
                <span className="kpi-icon kpi-icon-purple"><Receipt size={18} /></span>
              </div>
              <strong className="kpi-value">
                {summary ? money(summary.average_order_value, currency) : "—"}
              </strong>
              <p className="kpi-caption">AOV = Total revenue ÷ total orders</p>
            </article>
          </section>

          {summary && summary.total_orders === 0 ? (
            <section className="panel analytics-empty-card">
              <div className="empty-state">
                <strong>No sales match the selected date range.</strong>
                <p>
                  {summary.min_date && summary.max_date
                    ? `This dataset has sales between ${summary.min_date} and ${summary.max_date}.`
                    : "Import sales rows to populate the charts."}
                </p>
                {hasFilter && (
                  <button
                    className="secondary mt-3"
                    type="button"
                    onClick={() => { setStartDate(""); setEndDate(""); }}
                  >
                    <RotateCcw size={14} />Reset date filter
                  </button>
                )}
              </div>
            </section>
          ) : (
            <>
              {/* Revenue Trend — Line Chart */}
              <section className="chart-card chart-card-wide" aria-labelledby="trend-title">
                <div className="chart-header">
                  <div>
                    <h2 id="trend-title">Revenue trend</h2>
                    <p className="data-note">
                      Gross revenue over time ({granularity === "daily" ? "daily" : "monthly"} buckets, recorded sales days only).
                    </p>
                  </div>
                  <div className="segmented" role="group" aria-label="Trend granularity">
                    <button
                      type="button"
                      aria-pressed={granularity === "daily"}
                      disabled={busy || trendBusy}
                      onClick={() => void handleGranularityChange("daily")}
                    >
                      Daily
                    </button>
                    <button
                      type="button"
                      aria-pressed={granularity === "monthly"}
                      disabled={busy || trendBusy}
                      onClick={() => void handleGranularityChange("monthly")}
                    >
                      Monthly
                    </button>
                  </div>
                </div>
                <div className="chart-box">
                  <ResponsiveContainer width="100%" height={290}>
                    <LineChart data={trendData} margin={{ top: 12, right: 20, left: 4, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e6ecf5" vertical={false} />
                      <XAxis
                        dataKey="period"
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
                      <Tooltip content={(props) => <TrendTooltip {...props} currency={currency} />} />
                      <Line
                        type="monotone"
                        dataKey="revenueValue"
                        name="Revenue"
                        stroke="#214ce4"
                        strokeWidth={2.5}
                        dot={{ r: 4, fill: "#214ce4", stroke: "#ffffff", strokeWidth: 2 }}
                        activeDot={{ r: 6, fill: "#214ce4", stroke: "#dce6ff", strokeWidth: 4 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </section>

              {/* Bottom 2-column chart grid: Top 5 Products (Bar) + Category Breakdown (Donut) */}
              <div className="charts-grid">
                {/* Top 5 Products — Horizontal Bar Chart */}
                <section className="chart-card" aria-labelledby="top-products-title">
                  <div className="chart-header">
                    <div>
                      <h2 id="top-products-title">Top 5 products</h2>
                      <p className="data-note">Highest-grossing products ranked by total revenue.</p>
                    </div>
                  </div>
                  <div className="chart-box">
                    <ResponsiveContainer width="100%" height={280}>
                      <BarChart
                        data={productData}
                        layout="vertical"
                        margin={{ top: 8, right: 20, left: 8, bottom: 8 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#e6ecf5" horizontal={false} />
                        <XAxis
                          type="number"
                          tickFormatter={compactAxis}
                          tick={{ fill: "#53617b", fontSize: 12 }}
                          tickLine={false}
                          axisLine={{ stroke: "#dce3ed" }}
                        />
                        <YAxis
                          type="category"
                          dataKey="product"
                          width={112}
                          tick={{ fill: "#122039", fontSize: 12 }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <Tooltip
                          cursor={{ fill: "#f2f6ff" }}
                          content={(props) => <ProductTooltip {...props} currency={currency} />}
                        />
                        <Bar
                          dataKey="revenueValue"
                          name="Revenue"
                          fill="#214ce4"
                          radius={[0, 6, 6, 0]}
                          maxBarSize={32}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </section>

                {/* Category Breakdown — Donut Chart + Server Share Legend */}
                <section className="chart-card" aria-labelledby="category-title">
                  <div className="chart-header">
                    <div>
                      <h2 id="category-title">Category breakdown</h2>
                      <p className="data-note">Share of gross revenue grouped by product category.</p>
                    </div>
                  </div>
                  <div className="donut-layout">
                    <div className="chart-box donut-box">
                      <ResponsiveContainer width="100%" height={220}>
                        <PieChart>
                          <Pie
                            data={categoryData}
                            dataKey="revenueValue"
                            nameKey="category"
                            cx="50%"
                            cy="50%"
                            innerRadius="56%"
                            outerRadius="84%"
                            paddingAngle={3}
                            stroke="#ffffff"
                            strokeWidth={2}
                          />
                          <Tooltip content={(props) => <CategoryTooltip {...props} currency={currency} />} />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <ul className="category-legend" aria-label="Category revenue breakdown">
                      {categoryData.map(item => (
                        <li key={item.category}>
                          <span className="legend-label">
                            <span className="legend-dot" style={{ background: item.fill }} />
                            <span>
                              {item.category}
                              <small>{item.orders} {item.orders === 1 ? "order" : "orders"} · {item.revenue_share_pct}%</small>
                            </span>
                          </span>
                          <strong>{money(item.revenue, currency)}</strong>
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
