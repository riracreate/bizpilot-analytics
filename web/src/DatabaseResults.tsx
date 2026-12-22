import { useEffect, useRef, useState } from "react";
import { CircleAlert, LoaderCircle, RefreshCw } from "lucide-react";
import { CsvUpload } from "./CsvUpload";

type Dataset = { id: number; name: string; currency: string };
type DatabaseReport = {
  schema_ready: boolean;
  missing_tables: string[];
  counts: Record<"users" | "datasets" | "products" | "sales", number> | null;
  datasets: Dataset[];
};
type ProductRevenue = { product_id: number; product: string; sku: string; units: number; revenue: string };
type SalesReport = {
  dataset: Dataset | null;
  sales: { id: number; sale_date: string; product: string; sku: string; quantity: number; unit_price: string | null; revenue: string }[];
  totals: { sale_count: number; units: number; revenue: string };
  limit: number;
  offset: number;
  revenue_by_product: ProductRevenue[];
  daily_trend: { sale_date: string; units: number; revenue: string }[];
  top_products: ProductRevenue[];
};

async function request<T>(url: string, method = "GET"): Promise<T> {
  const response = await fetch(url, { method, signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : `Request failed (HTTP ${response.status}).`);
  }
  return response.json();
}

// Preserve the decimal string returned by the API; there is no client-side money math.
function money(value: string, currency: string) {
  return `${currency} ${value}`;
}

export function DatabaseResults({
  active = true,
  revision,
  selectedDatasetId,
  onDataChanged,
  onSelectDataset,
}: {
  active?: boolean;
  revision: number;
  selectedDatasetId?: number;
  onDataChanged?: (datasetId?: number) => void;
  onSelectDataset?: (datasetId: number) => void;
}) {
  const [database, setDatabase] = useState<DatabaseReport | null>(null);
  const [sales, setSales] = useState<SalesReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const currentRequest = useRef(0);
  const selectedId = useRef<number | undefined>(selectedDatasetId);

  useEffect(() => {
    if (selectedDatasetId !== undefined) selectedId.current = selectedDatasetId;
  }, [selectedDatasetId]);

  async function load(seed = false, datasetId = selectedId.current, offset = 0) {
    const requestId = ++currentRequest.current;
    setBusy(true);
    setError("");
    setNotice("");
    setSales(null);
    setDatabase(null);
    try {
      if (seed) {
        const result = await request<{ dataset: Dataset }>("/api/database/seed", "POST");
        datasetId = result.dataset.id;
        onDataChanged?.(datasetId);
      }
      const status = await request<DatabaseReport>("/api/database");
      if (requestId !== currentRequest.current) return;
      setDatabase(status);
      if (status.schema_ready) {
        const query = new URLSearchParams({ limit: "20", offset: String(offset) });
        if (datasetId !== undefined) query.set("dataset_id", String(datasetId));
        const result = await request<SalesReport>(`/api/sales?${query}`);
        if (requestId !== currentRequest.current) return;
        selectedId.current = result.dataset?.id;
        setSales(result);
      }
      if (seed) setNotice("Sample data is ready. Seeding again keeps the same rows.");
    } catch (cause) {
      if (requestId !== currentRequest.current) return;
      const detail = cause instanceof Error && cause.name !== "TimeoutError" && cause.name !== "TypeError"
        ? cause.message : "Could not reach the API in time. Check the local stack and refresh.";
      setError(seed ? `${detail} Refresh to check whether the seed completed before retrying.` : detail);
    } finally {
      if (requestId === currentRequest.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!active) return;
    void load();
    return () => { currentRequest.current += 1; };
  }, [active, revision]);

  const currency = sales?.dataset?.currency ?? "USD";
  return <section className="database-results" aria-labelledby="database-title" aria-busy={busy}>
    <div className="database-heading">
      <div><small>Phase 03 / CSV & sales data</small><h2 id="database-title">Your sales database</h2>
        <p>Live table counts and sales summaries from PostgreSQL.</p></div>
      <div className="database-actions">
        <button className="secondary" disabled={busy || uploading} onClick={() => void load()}>
          <RefreshCw size={15} className={busy ? "animate-spin" : ""}/>Refresh data
        </button>
        <button className="action" disabled={busy || uploading} onClick={() => void load(true)}>Seed sample data</button>
      </div>
    </div>
    <CsvUpload disabled={busy} onBusyChange={setUploading} onImported={datasetId => {
      onDataChanged?.(datasetId);
      void load(false, datasetId);
    }}/>
    {busy && <p className="loading" role="status"><LoaderCircle size={16} className="animate-spin"/>Loading database results…</p>}
    {error && <div className="problem" role="alert"><CircleAlert size={18}/>{error}</div>}
    {notice && <p className="healthy" role="status">{notice}</p>}
    {database && !database.schema_ready && <div className="empty-state">
      <strong>Connected. The sales tables are not set up yet.</strong>
      <p>Import a CSV or seed sample data to create users, datasets, products and sales.</p>
      <p>Missing tables: {database.missing_tables.join(", ")}.</p>
    </div>}
    {database?.counts && <div className="table-counts" aria-label="Database row counts">
      {Object.entries(database.counts).map(([table, count]) => <div key={table}>
        <span>{table}</span><strong>{count}</strong><small>rows</small>
      </div>)}
    </div>}
    {sales && <>
      {database && database.datasets.length > 0 && <label className="dataset-picker">
        Dataset
        <select value={sales.dataset?.id ?? ""} disabled={busy || uploading}
          onChange={event => {
            const nextId = Number(event.target.value);
            onSelectDataset?.(nextId);
            void load(false, nextId);
          }}>
          {database.datasets.map(dataset => <option key={dataset.id} value={dataset.id}>
            {dataset.name} ({dataset.currency})
          </option>)}
        </select>
      </label>}
      {sales.totals.sale_count === 0 ? <div className="empty-state">
        <strong>{sales.dataset ? "This dataset has no sales yet." : "Your tables are ready and empty."}</strong>
        <p>Import a CSV or seed the fictional sample to explore product revenue and daily trends.</p>
      </div> : <>
        <div className="sales-totals">
          <div><span>Gross revenue</span><strong>{money(sales.totals.revenue, currency)}</strong></div>
          <div><span>Units sold</span><strong>{sales.totals.units}</strong></div>
          <div><span>Sales rows</span><strong>{sales.totals.sale_count}</strong></div>
        </div>
        <p className="data-note">Revenue uses the reported CSV total, or quantity × unit price when only price is supplied.
          Summaries include the entire selected dataset. A dash means no unit price was supplied.</p>
        <div className="summary-grid">
          <div className="summary-card"><h3>Revenue by product</h3>
            <ul>{sales.revenue_by_product.map(product => <li key={product.product_id}>
              <span>{product.product}<small>{product.units} units · {product.sku}</small></span>
              <strong>{money(product.revenue, currency)}</strong>
            </li>)}</ul>
          </div>
          <div className="summary-card"><h3>Daily trend</h3>
            <ul>{sales.daily_trend.map(day => <li key={day.sale_date}>
              <span>{day.sale_date}<small>{day.units} units</small></span>
              <strong>{money(day.revenue, currency)}</strong>
            </li>)}</ul>
            <p className="data-note">Days with recorded sales only.</p>
          </div>
          <div className="summary-card"><h3>Top 3 products</h3>
            <ol>{sales.top_products.map((product, index) => <li key={product.product_id}>
              <span>{index + 1}. {product.product}</span><strong>{money(product.revenue, currency)}</strong>
            </li>)}</ol>
            <p className="data-note">Ranked by gross revenue.</p>
          </div>
        </div>
        <h3 className="sales-title">Sales records</h3>
        <div className="sales-table-scroll"><table className="sales-table">
          <caption>Sales in {sales.dataset?.name}, newest first. Amounts in {currency}.</caption>
          <thead><tr><th scope="col">Date</th><th scope="col">Product</th><th scope="col">Quantity</th>
            <th scope="col">Unit price</th><th scope="col">Revenue</th></tr></thead>
          <tbody>{sales.sales.map(sale => <tr key={sale.id}>
            <td>{sale.sale_date}</td><td>{sale.product}<small>{sale.sku}</small></td><td>{sale.quantity}</td>
            <td>{sale.unit_price === null ? "—" : money(sale.unit_price, currency)}</td><td>{money(sale.revenue, currency)}</td>
          </tr>)}</tbody>
        </table></div>
        <div className="pagination">
          <span>{sales.sales.length ? sales.offset + 1 : 0}–{sales.offset + sales.sales.length} of {sales.totals.sale_count} records</span>
          <button className="secondary" disabled={busy || uploading || sales.offset === 0}
            onClick={() => void load(false, sales.dataset?.id, Math.max(0, sales.offset - sales.limit))}>Previous</button>
          <button className="secondary" disabled={busy || uploading || sales.offset + sales.sales.length >= sales.totals.sale_count}
            onClick={() => void load(false, sales.dataset?.id, sales.offset + sales.limit)}>Next</button>
        </div>
      </>}
    </>}
  </section>;
}
