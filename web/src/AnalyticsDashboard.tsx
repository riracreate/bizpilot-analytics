import { ReactNode, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Calendar,
  CircleAlert,
  Database,
  DollarSign,
  FileUp,
  LoaderCircle,
  Package,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShoppingBag,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Pie,
  PieChart,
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

// Roam-inspired warm amber, charcoal, bronze & stone-mint palette.
const CATEGORY_COLORS = ["#F5B73B", "#232524", "#D9822B", "#6D7673", "#3DA676", "#9A978E"];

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

      // Pair requests to stay well within local PGlite's 4-connection cap.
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
    setShowUpload(false);
    setNotice(`CSV imported into dataset #${datasetId}. Dashboard updated.`);
    onDataChanged(datasetId);
  }

  const currency = summary?.dataset?.currency ?? "USD";
  const hasFilter = Boolean(startDate || endDate);
  const isEmptyDb = Boolean(database && (!database.schema_ready || database.datasets.length === 0));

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

  /* ========================================================================
     LEFT DARK ATMOSPHERIC STAGE
     ======================================================================== */
  const leftStage = (
    <div className="stage-stack view-stage" aria-busy={busy || seeding}>
      {alertBanner}
      {error && <div className="problem-dark" role="alert"><CircleAlert size={17} />{error}</div>}
      {notice && <div className="notice-dark reveal-card" role="status"><i />{notice}</div>}

      <div className="stage-heading-row">
        <div>
          <h1 className="stage-title">Sales overview</h1>
          <p className="stage-sub">
            {summary
              ? `${summary.total_orders} orders · ${summary.total_units} units · ${currency}`
              : busy ? "Loading live PostgreSQL metrics…" : "Connect or seed a dataset to explore"}
          </p>
        </div>
        <div className="stage-pills-inline">
          <button
            type="button"
            className="glass-pill-btn"
            onClick={() => void loadAll(selectedDatasetId, granularity)}
            disabled={busy || uploading}
          >
            <RefreshCw size={13} className={busy ? "animate-spin" : ""} />Refresh
          </button>
          <button
            type="button"
            className="amber-pill-btn"
            onClick={() => setShowUpload(open => !open)}
          >
            {showUpload ? <X size={14} /> : <FileUp size={14} />}
            {showUpload ? "Close CSV" : "Upload CSV"}
          </button>
        </div>
      </div>

      {isEmptyDb ? (
        <section className="callout-white reveal-card">
          <div className="callout-top">
            <div>
              <h2>Ready to analyze</h2>
              <p className="callout-sub">
                {!database?.schema_ready
                  ? "PostgreSQL is online, with no sales tables yet."
                  : "Tables are ready. Import a CSV or seed sample sales."}
              </p>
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
          {/* Floating Crisp-White KPI Callout Card (mirroring Roam's #38 Cabo Jubi Station card) */}
          <section className="callout-white stagger-1" aria-label="Key performance metrics">
            <div className="callout-top">
              <div>
                <h2 className="callout-title">
                  {summary?.dataset?.name ?? "Loading dataset…"}
                </h2>
                <p className="callout-sub">
                  {hasFilter
                    ? `Filtered: ${startDate || summary?.min_date || "start"} → ${endDate || summary?.max_date || "end"}`
                    : summary?.min_date && summary?.max_date
                      ? `${summary.min_date} – ${summary.max_date} · Exact SQL NUMERIC`
                      : "Server-aggregated KPIs"}
                </p>
              </div>
              <span className="status-mint"><i />Live SQL</span>
            </div>

            <div className="callout-kpi-row">
              {/* Total Revenue: sum of stored line revenues across matching sales */}
              <div className="kpi-pill-block">
                <span className="kpi-micro-label">Total Revenue</span>
                <div className="kpi-pill kpi-pill-amber">
                  <DollarSign size={15} />
                  <strong>
                    <AnimatedValue value={summary?.total_revenue} prefix={`${currency} `} />
                  </strong>
                </div>
              </div>

              {/* Total Orders: count of sales transactions matching the active filter */}
              <div className="kpi-pill-block">
                <span className="kpi-micro-label">Orders</span>
                <div className="kpi-pill kpi-pill-stone">
                  <ShoppingBag size={14} />
                  <strong>
                    <AnimatedValue value={summary ? summary.total_orders.toLocaleString() : null} />
                  </strong>
                </div>
              </div>

              {/* Average Order Value (AOV): total_revenue / total_orders rounded on server */}
              <div className="kpi-pill-block">
                <span className="kpi-micro-label">Avg Order (AOV)</span>
                <div className="kpi-pill kpi-pill-stone">
                  <Receipt size={14} />
                  <strong>
                    <AnimatedValue value={summary?.average_order_value} prefix={`${currency} `} />
                  </strong>
                </div>
              </div>
            </div>
          </section>

          {summary && summary.total_orders === 0 ? (
            <section className="stage-glass-card reveal-card">
              <div className="glass-empty">
                <strong>No sales match the selected date range.</strong>
                <p>
                  {summary.min_date && summary.max_date
                    ? `Available sales span ${summary.min_date} to ${summary.max_date}.`
                    : "Import sales rows to populate charts."}
                </p>
                {hasFilter && (
                  <button
                    className="amber-pill-btn mt-3"
                    type="button"
                    onClick={() => { setStartDate(""); setEndDate(""); }}
                  >
                    <RotateCcw size={13} />Reset dates
                  </button>
                )}
              </div>
            </section>
          ) : (
            <>
              {/* Glowing Golden-Amber Revenue Trend Line Chart on Dark Atmospheric Stage */}
              <section className="stage-glass-card stagger-2" aria-labelledby="trend-title">
                <div className="glass-card-head">
                  <div>
                    <h2 id="trend-title">Revenue trend</h2>
                    <p>Gross revenue ({granularity} buckets · recorded sales days)</p>
                  </div>
                  <div className="glass-segmented" role="group" aria-label="Trend granularity">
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
                  <ResponsiveContainer width="100%" height={235}>
                    <AreaChart data={trendData} margin={{ top: 10, right: 16, left: -4, bottom: 4 }}>
                      <defs>
                        <linearGradient id="amberRouteFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#F5B73B" stopOpacity={0.34} />
                          <stop offset="100%" stopColor="#F5B73B" stopOpacity={0.0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" vertical={false} />
                      <XAxis
                        dataKey="period"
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
                      <Tooltip content={(props) => <TrendTooltip {...props} currency={currency} />} />
                      <Area
                        type="monotone"
                        dataKey="revenueValue"
                        name="Revenue"
                        stroke="#F5B73B"
                        strokeWidth={3}
                        fill="url(#amberRouteFill)"
                        dot={{ r: 4.5, fill: "#F5B73B", stroke: "#181b1c", strokeWidth: 2 }}
                        activeDot={{ r: 7, fill: "#FFFFFF", stroke: "#F5B73B", strokeWidth: 3 }}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </section>

              {/* Top 5 Products Horizontal Bar Chart on Dark Atmospheric Stage */}
              <section className="stage-glass-card stagger-3" aria-labelledby="top-products-title">
                <div className="glass-card-head">
                  <div>
                    <h2 id="top-products-title">Top 5 products</h2>
                    <p>Highest-grossing products ranked by total revenue</p>
                  </div>
                </div>
                <div className="chart-box">
                  <ResponsiveContainer width="100%" height={205}>
                    <BarChart
                      data={productData}
                      layout="vertical"
                      margin={{ top: 4, right: 18, left: 6, bottom: 4 }}
                    >
                      <defs>
                        <linearGradient id="amberBarFill" x1="0" y1="0" x2="1" y2="0">
                          <stop offset="0%" stopColor="#D9822B" />
                          <stop offset="100%" stopColor="#F5B73B" />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" horizontal={false} />
                      <XAxis
                        type="number"
                        tickFormatter={compactAxis}
                        tick={{ fill: "#9ca3a0", fontSize: 11.5 }}
                        tickLine={false}
                        axisLine={{ stroke: "rgba(255,255,255,0.12)" }}
                      />
                      <YAxis
                        type="category"
                        dataKey="product"
                        width={106}
                        tick={{ fill: "#f2f2ef", fontSize: 12, fontWeight: 500 }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip
                        cursor={{ fill: "rgba(255,255,255,0.05)" }}
                        content={(props) => <ProductTooltip {...props} currency={currency} />}
                      />
                      <Bar
                        dataKey="revenueValue"
                        name="Revenue"
                        fill="url(#amberBarFill)"
                        radius={[0, 8, 8, 0]}
                        maxBarSize={26}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </>
          )}
        </>
      )}
    </div>
  );

  /* ========================================================================
     RIGHT WARM PUTTY INSPECTOR PANEL (#E3E2DD)
     ======================================================================== */
  const rightPanel = (
    <div className="panel-stack view-stage">
      {/* Top White Pill Search/Dataset Bar + Circular Utility Buttons (Roam right-panel header) */}
      <div className="panel-topbar">
        <label className="white-pill-select" aria-label="Select dataset">
          <Database size={15} />
          <select
            value={summary?.dataset?.id ?? selectedDatasetId ?? ""}
            disabled={busy || uploading || !database?.datasets.length}
            onChange={event => {
              setNotice("");
              onSelectDataset(Number(event.target.value));
            }}
          >
            {(database?.datasets ?? []).length === 0 ? (
              <option value="">No datasets loaded</option>
            ) : (
              (database?.datasets ?? []).map(dataset => (
                <option key={dataset.id} value={dataset.id}>
                  {dataset.name} ({dataset.currency})
                </option>
              ))
            )}
          </select>
        </label>

        <button
          type="button"
          className="white-circle-btn"
          title="Upload sales CSV"
          aria-label="Upload sales CSV"
          onClick={() => setShowUpload(open => !open)}
        >
          {showUpload ? <X size={16} /> : <FileUp size={16} />}
          {database && database.datasets.length > 0 && (
            <span className="circle-badge">{database.datasets.length}</span>
          )}
        </button>

        <button
          type="button"
          className="dark-circle-btn"
          title="Open Forecasting"
          aria-label="Open Forecasting"
          onClick={() => onSelectPage("forecast")}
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

      {/* Roam Signature Title + Golden-Amber ID Pill */}
      <div className="panel-entity-head">
        <div>
          <h2 className="panel-title">Category &amp; Filters</h2>
          <div className="entity-badges">
            <span className="amber-id-pill">
              Dataset #{summary?.dataset?.id ?? "—"} · {currency}
            </span>
            {hasFilter && (
              <button
                type="button"
                className="reset-chip"
                onClick={() => { setStartDate(""); setEndDate(""); }}
              >
                <RotateCcw size={11} />Reset dates
              </button>
            )}
          </div>
        </div>
      </div>

      {/* White Floating Highlight Card: Category Donut + Date Span Timeline (mirroring "Last ride" card) */}
      <section className="panel-white-card stagger-2" aria-labelledby="category-title">
        <div className="white-card-top">
          <span id="category-title" className="white-card-label">Category breakdown</span>
          <span className="time-pill">
            {categoryData.length} {categoryData.length === 1 ? "group" : "groups"}
          </span>
        </div>

        {categoryData.length > 0 ? (
          <div className="putty-donut-row">
            <div className="putty-donut-wrap">
              <ResponsiveContainer width="100%" height={148}>
                <PieChart>
                  <Pie
                    data={categoryData}
                    dataKey="revenueValue"
                    nameKey="category"
                    cx="50%"
                    cy="50%"
                    innerRadius="55%"
                    outerRadius="86%"
                    paddingAngle={3}
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                  <Tooltip content={(props) => <CategoryTooltip {...props} currency={currency} />} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <ul className="putty-cat-list" aria-label="Category revenue breakdown">
              {categoryData.map(item => (
                <li key={item.category}>
                  <span className="putty-cat-name">
                    <i style={{ background: item.fill }} />
                    <span>{item.category}</span>
                  </span>
                  <span className="putty-cat-val">
                    <b>{item.revenue_share_pct}%</b>
                    <small>{money(item.revenue, currency)}</small>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="panel-muted-text">No category data in this range.</p>
        )}

        {/* Roam-style Amber Dot-Line-Dot Date Filter Span */}
        <div className="date-timeline-box">
          <div className="timeline-track" aria-hidden="true">
            <span className="tl-dot" />
            <span className="tl-line" />
            <span className="tl-badge"><Calendar size={12} /></span>
            <span className="tl-line" />
            <span className="tl-dot" />
          </div>
          <div className="date-inputs-pair">
            <label>
              <span>From date</span>
              <input
                type="date"
                value={startDate}
                min={summary?.min_date ?? undefined}
                max={endDate || summary?.max_date || undefined}
                disabled={busy || uploading}
                onChange={event => { setNotice(""); setStartDate(event.target.value); }}
              />
            </label>
            <label>
              <span>To date</span>
              <input
                type="date"
                value={endDate}
                min={startDate || summary?.min_date || undefined}
                max={summary?.max_date ?? undefined}
                disabled={busy || uploading}
                onChange={event => { setNotice(""); setEndDate(event.target.value); }}
              />
            </label>
          </div>
          {dateRangeInvalid && <p className="panel-error-inline">Start date cannot be after end date.</p>}
        </div>
      </section>

      {/* Stacked Deep Matte Charcoal Cards (#1E1F1E) — Mirroring Roam's "Latest journeys" */}
      <div className="journeys-header">
        <div className="journeys-title">
          <h3>Top movers</h3>
          <span>{productData.length}</span>
        </div>
        <button
          type="button"
          className="view-all-pill"
          onClick={() => onSelectPage("forecast")}
        >
          Forecast
        </button>
      </div>

      <div className="charcoal-stack">
        {productData.slice(0, 3).map((item, idx) => (
          <button
            key={item.product_id}
            type="button"
            className="charcoal-card stagger-3"
            onClick={() => onSelectPage("forecast")}
            title={`Inspect forecast for ${item.product}`}
          >
            <div className="cc-left">
              <span className="cc-rank">#{idx + 1}</span>
              <span className="cc-cat">{item.category}</span>
            </div>
            <div className="cc-right">
              <div className="cc-top-row">
                <span className="cc-meta">{item.units} units</span>
                <span className="cc-center-pill">{item.orders} {item.orders === 1 ? "order" : "orders"}</span>
                <strong className="cc-money">{money(item.revenue, currency)}</strong>
              </div>
              <div className="cc-timeline" aria-hidden="true">
                <i className="cc-dot" />
                <span className="cc-bar" />
                <span className="cc-icon"><Package size={11} /></span>
                <span className="cc-bar" />
                <i className="cc-dot" />
              </div>
              <div className="cc-bottom-row">
                <strong>{item.product}</strong>
                <span>{item.sku}</span>
              </div>
            </div>
          </button>
        ))}
        {productData.length === 0 && (
          <div className="charcoal-empty">No products recorded for the active filter.</div>
        )}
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
