import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUpRight,
  BarChart3,
  Check,
  ChevronRight,
  CircleAlert,
  CodeXml,
  Copy,
  Database,
  LoaderCircle,
  Monitor,
  RefreshCw,
  Server,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import "./style.css";
import { AiInsights } from "./AiInsights";
import { AnalyticsDashboard } from "./AnalyticsDashboard";
import { DatabaseResults } from "./DatabaseResults";
import { SalesForecast } from "./SalesForecast";

type Report = {
  status: "ok" | "unavailable";
  database: "PGlite" | "PostgreSQL";
  query: string;
  result: number | null;
};

type Check = { report: Report | null; http: number | null; time: string; ms: number };
type Layer = 0 | 1 | 2;
type Page = "analytics" | "forecast" | "ai" | "database";
const icons = [Monitor, Server, Database];
const names = ["React", "FastAPI", "PostgreSQL"];
const labels = ["Frontend", "Backend", "Database"];
const files = ["web/src/main.tsx", "server/main.py", "server/database.py"];

// The connection check stays separate from schema readiness and sales queries.
async function runCheck(): Promise<Check> {
  const start = performance.now();
  let report: Report | null = null;
  let http = null;
  try {
    const response = await fetch("/api/health", { signal: AbortSignal.timeout(6000) });
    http = response.status;
    const payload = await response.json();
    if (payload?.status === "ok" || payload?.status === "unavailable") report = payload;
  } catch {
    // A network failure or Vite proxy error is different from a database error.
  }
  const time = new Date().toLocaleTimeString("en-GB");
  return { report, http, time, ms: Math.round(performance.now() - start) };
}

function App() {
  const [page, setPage] = useState<Page>("analytics");
  const [check, setCheck] = useState<Check | null>(null);
  const [layer, select] = useState<Layer>(2);
  const [analyticsRevision, setAnalyticsRevision] = useState(0);
  const [forecastRevision, setForecastRevision] = useState(0);
  const [aiRevision, setAiRevision] = useState(0);
  const [dbRevision, setDbRevision] = useState(0);
  const [selectedDatasetId, setSelectedDatasetId] = useState<number | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);

  async function refresh() {
    setCheck(null);
    setCopied(false);
    setCopyError(false);
    setCheck(await runCheck());
    setAnalyticsRevision(value => value + 1);
    setForecastRevision(value => value + 1);
    setAiRevision(value => value + 1);
    setDbRevision(value => value + 1);
  }
  useEffect(() => { void refresh(); }, []);

  // Keep Analytics, Forecasting, AI Insights, and Database views synchronized whenever CSV data changes.
  function handleAnalyticsDataChanged(datasetId?: number) {
    if (datasetId !== undefined) setSelectedDatasetId(datasetId);
    setAnalyticsRevision(value => value + 1);
    setForecastRevision(value => value + 1);
    setAiRevision(value => value + 1);
    setDbRevision(value => value + 1);
  }

  function handleDatabaseDataChanged(datasetId?: number) {
    if (datasetId !== undefined) setSelectedDatasetId(datasetId);
    setAnalyticsRevision(value => value + 1);
    setForecastRevision(value => value + 1);
    setAiRevision(value => value + 1);
  }

  const report = check?.report;
  const ok = check?.http === 200 && report?.status === "ok" && report.result === 1;
  const title = !check ? "Checking connections…" : ok ? "All systems connected" :
    report ? "Database unavailable" : "API unavailable";
  const states = ["Running", !check ? "Checking" : report ? "Online" : "Offline",
    !check ? "Checking" : ok ? "Connected" : report ? "Offline" : "Unknown"];
  const text = [
    "React sends a GET request to the API. Vite forwards it to FastAPI on port 8000. The response updates the status you see above.",
    "FastAPI receives the request, checks the database and returns JSON. A result of 1 means the database answered the test query.",
    "The connection query confirms PostgreSQL can respond. Below, import a sales CSV or seed a fictional dataset, then explore summaries calculated by SQL.",
  ];
  const code = [
    'const response = await fetch("/api/health");\nconst data = await response.json();',
    !check ? "Waiting for the API…" : report ? JSON.stringify(report, null, 2) : "No valid response from FastAPI.",
    report ? report.query + ";\n\n-- " + (ok ? "Returned " + report.result : "No result") : "Waiting for a database check.",
  ][layer];

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch { setCopyError(true); }
  }

  return <>
    <header className="border-b border-slate-200 bg-white">
      <div className="wrap topbar">
        <div className="flex items-center gap-2.5">
          <img src="/mark.svg" alt="" width="33" height="33" />
          <strong className="text-[21px] tracking-[-.05em]">BizPilot</strong>
          <span className="env">Local development</span>
        </div>
        <nav className="page-nav" aria-label="Primary">
          <button
            type="button"
            aria-current={page === "analytics" ? "page" : undefined}
            onClick={() => setPage("analytics")}
          >
            <BarChart3 size={15} />Analytics
          </button>
          <button
            type="button"
            aria-current={page === "forecast" ? "page" : undefined}
            onClick={() => setPage("forecast")}
          >
            <TrendingUp size={15} />Forecasting
          </button>
          <button
            type="button"
            aria-current={page === "ai" ? "page" : undefined}
            onClick={() => setPage("ai")}
          >
            <Sparkles size={15} />AI Insights
          </button>
          <button
            type="button"
            aria-current={page === "database" ? "page" : undefined}
            onClick={() => setPage("database")}
          >
            <Database size={15} />Data &amp; CSV
          </button>
        </nav>
        <div className="topbar-right">
          <span className={`status-pill ${ok ? "healthy" : !check ? "loading" : "error"}`} title={title}>
            <i />{!check ? "Checking" : ok ? "Connected" : "Offline"}
          </span>
          <a className="docs" href="http://127.0.0.1:8000/docs" target="_blank" rel="noreferrer">
            API docs <ArrowUpRight size={16} />
          </a>
        </div>
      </div>
    </header>
    <main className="wrap">
      {check && !ok && <div className="problem mt-5" role="alert"><CircleAlert size={18} />
        {report ? "Check the database process or connection URL, then run the check again." :
          "Check whether the API is running on port 8000, then run the check again."}</div>}

      <div hidden={page !== "analytics"}>
        <AnalyticsDashboard
          active={page === "analytics"}
          revision={analyticsRevision}
          selectedDatasetId={selectedDatasetId}
          onSelectDataset={setSelectedDatasetId}
          onDataChanged={handleAnalyticsDataChanged}
        />
      </div>

      <div hidden={page !== "forecast"}>
        <SalesForecast
          active={page === "forecast"}
          revision={forecastRevision}
          selectedDatasetId={selectedDatasetId}
          onSelectDataset={setSelectedDatasetId}
          onDataChanged={handleAnalyticsDataChanged}
        />
      </div>

      <div hidden={page !== "ai"}>
        <AiInsights
          active={page === "ai"}
          revision={aiRevision}
          selectedDatasetId={selectedDatasetId}
          onSelectDataset={setSelectedDatasetId}
          onDataChanged={handleAnalyticsDataChanged}
        />
      </div>

      <div hidden={page !== "database"}>
        <div className="heading flex items-center justify-between gap-3">
          <div>
            <h1>Database &amp; connections</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" role="status">
              <span className={ok ? "healthy" : !check ? "loading" : "error"}><i />{title}</span>
              {check && <span className="text-slate-500">Last checked at {check.time}</span>}
            </div>
          </div>
          <button className="action" onClick={refresh} disabled={!check}>
            <RefreshCw size={16} className={!check ? "animate-spin" : ""} />{check ? "Run check" : "Checking"}
          </button>
        </div>

        <section className="panel" aria-label="Connection path">
          <div className="path">
            {([0, 1, 2] as const).map((id) => {
              const Icon = icons[id];
              const state = states[id];
              return <div className="stage" key={id}>
                {id !== 0 && <div className="link" aria-hidden="true">
                  <span>{id === 1 ? "HTTP" : "SQL"}</span><ChevronRight size={15} />
                </div>}
                <button className="node" aria-pressed={layer === id} aria-controls="details"
                  onClick={() => { select(id); setCopied(false); setCopyError(false); }}>
                  <span className="icon"><Icon size={25} strokeWidth={1.8} /></span>
                  <span className="caption">{labels[id]}</span>
                  <strong>{names[id]}</strong>
                  <span className={state === "Offline" ? "error" : ["Checking", "Unknown"].includes(state) ? "loading" : "healthy"}>
                    {state === "Checking" ? <LoaderCircle className="animate-spin" size={13} /> : <i />}{state}
                  </span>
                </button>
              </div>;
            })}
          </div>
          <div id="details" className="inspector">
            <div className="explain">
              <small>Step 0{layer + 1} / 03</small>
              <h2>{["Send the request", "Inspect the response", "Verify the query"][layer]}</h2>
              <p>{text[layer]}</p>
              <div className="source"><CodeXml size={16} />{files[layer]}</div>
            </div>
            <div className="code">
              <div className="code-top">
                <span>{["TypeScript", "GET /api/health", report?.database ?? "SQL"][layer]}</span>
                {layer === 1 && check && <span className="timing">{check.http ?? "No response"} · {check.ms} ms</span>}
                <button onClick={copy} title="Copy code" aria-label="Copy code">
                  {copied ? <Check size={15} /> : <Copy size={15} />}
                </button>
              </div>
              <pre>{code}</pre>
              {copyError && <div className="px-4 pb-3 text-xs">Select the text to copy it manually.</div>}
            </div>
          </div>
          <div hidden={layer !== 2}>
            <DatabaseResults
              active={page === "database"}
              revision={dbRevision}
              selectedDatasetId={selectedDatasetId}
              onSelectDataset={setSelectedDatasetId}
              onDataChanged={handleDatabaseDataChanged}
            />
          </div>
        </section>
      </div>

      <footer className="flex flex-wrap justify-between gap-2">
        <span>
          {page === "analytics"
            ? "All metrics are calculated on the server in PostgreSQL."
            : page === "forecast"
              ? "Forecasts are computed on the server with damped linear regression."
              : page === "ai"
                ? "AI responses are grounded via RAG in live PostgreSQL summaries and forecasts."
                : "Select a layer above to follow the request."}
        </span>
        <span>{report?.database === "PGlite" ? "Local database · PGlite" : "BizPilot · Development"}</span>
      </footer>
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);
