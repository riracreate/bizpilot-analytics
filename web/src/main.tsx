import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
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
} from "lucide-react";
import "./style.css";
import { AiInsights } from "./AiInsights";
import { AnalyticsDashboard } from "./AnalyticsDashboard";
import { DatabaseResults } from "./DatabaseResults";
import { NAV_ITEMS, Page, RoamFrame, SystemHealth } from "./RoamFrame";
import { SalesForecast } from "./SalesForecast";

type Report = {
  status: "ok" | "unavailable";
  database: "PGlite" | "PostgreSQL";
  query: string;
  result: number | null;
};

type Check = { report: Report | null; http: number | null; time: string; ms: number };
type Layer = 0 | 1 | 2;

const icons = [Monitor, Server, Database];
const names = ["React", "FastAPI", "PostgreSQL"];
const labels = ["Frontend", "Backend", "Database"];
const files = ["web/src/main.tsx", "server/main.py", "server/database.py"];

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
    // A network failure or proxy error is distinct from a database error.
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

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      const match = NAV_ITEMS.find(item => item.shortcut === event.key);
      if (match) setPage(match.id);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [page]);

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
    "React sends a GET request to the API. Vite or Nginx forwards it to FastAPI. The response updates the status beacon.",
    "FastAPI receives the request, checks PostgreSQL and returns JSON. A result of 1 confirms the probe query succeeded.",
    "PostgreSQL answers SELECT 1 and executes all server-side sales aggregations, forecasts, and RAG retrievals.",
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

  const health: SystemHealth = {
    ok,
    checking: !check,
    databaseName: report?.database ?? "PostgreSQL",
    ms: check?.ms ?? null,
    time: check?.time ?? null,
    onRefresh: () => void refresh(),
  };

  const connectionAlert = check && !ok ? (
    <div className="problem-dark" role="alert">
      <CircleAlert size={17} />
      {report
        ? "Check the database process or connection URL, then refresh."
        : "Check whether the API is running on port 8000, then refresh."}
    </div>
  ) : null;

  const databaseLeftStage = (
    <div className="stage-stack view-stage">
      {connectionAlert}
      <div className="stage-heading-row">
        <div>
          <h1 className="stage-title">Data &amp; Stack</h1>
          <p className="stage-sub">
            {title}{check ? ` · Last checked at ${check.time}` : ""}
          </p>
        </div>
        <button className="glass-pill-btn" onClick={refresh} disabled={!check}>
          <RefreshCw size={14} className={!check ? "animate-spin" : ""} />
          {check ? "Run check" : "Checking"}
        </button>
      </div>

      {/* Animated Dark-Glass Connection Architecture */}
      <section className="stage-glass-card" aria-label="Connection path">
        <div className="roam-path">
          {([0, 1, 2] as const).map((id) => {
            const Icon = icons[id];
            const state = states[id];
            return (
              <div className="stage" key={id}>
                {id !== 0 && (
                  <div className={`link ${ok ? "link-live" : ""}`} aria-hidden="true">
                    <span>{id === 1 ? "HTTP" : "SQL"}</span>
                    <i className="signal-pulse" />
                    <ChevronRight size={15} />
                  </div>
                )}
                <button
                  className="roam-node"
                  aria-pressed={layer === id}
                  aria-controls="details"
                  onClick={() => { select(id); setCopied(false); setCopyError(false); }}
                >
                  <span className="roam-node-icon"><Icon size={21} strokeWidth={1.9} /></span>
                  <span className="roam-node-cap">{labels[id]}</span>
                  <strong>{names[id]}</strong>
                  <span className={`node-status ${state === "Offline" ? "is-err" : ["Checking", "Unknown"].includes(state) ? "is-load" : "is-ok"}`}>
                    {state === "Checking" ? <LoaderCircle className="animate-spin" size={12} /> : <i />}{state}
                  </span>
                </button>
              </div>
            );
          })}
        </div>

        <div id="details" className="roam-inspector">
          <div className="roam-explain">
            <span className="amber-tag">Step 0{layer + 1} / 03</span>
            <h2>{["Send the request", "Inspect the response", "Verify the query"][layer]}</h2>
            <p>{text[layer]}</p>
            <div className="roam-source"><CodeXml size={14} />{files[layer]}</div>
          </div>
          <div className="roam-code">
            <div className="code-top">
              <span>{["TypeScript", "GET /api/health", report?.database ?? "SQL"][layer]}</span>
              {layer === 1 && check && <span className="timing">{check.http ?? "No response"} · {check.ms} ms</span>}
              <button onClick={copy} title="Copy code" aria-label="Copy code">
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
            <pre>{code}</pre>
            {copyError && <div className="px-4 pb-3 text-xs">Select the text to copy it manually.</div>}
          </div>
        </div>
      </section>
    </div>
  );

  // Each view supplies both its Dark Left Stage and its Warm Putty Right Panel inside RoamFrame.
  return (
    <>
      <div hidden={page !== "analytics"}>
        <AnalyticsDashboard
          active={page === "analytics"}
          revision={analyticsRevision}
          selectedDatasetId={selectedDatasetId}
          onSelectDataset={setSelectedDatasetId}
          onDataChanged={handleAnalyticsDataChanged}
          page={page}
          onSelectPage={setPage}
          health={health}
          alertBanner={connectionAlert}
        />
      </div>

      <div hidden={page !== "forecast"}>
        <SalesForecast
          active={page === "forecast"}
          revision={forecastRevision}
          selectedDatasetId={selectedDatasetId}
          onSelectDataset={setSelectedDatasetId}
          onDataChanged={handleAnalyticsDataChanged}
          page={page}
          onSelectPage={setPage}
          health={health}
          alertBanner={connectionAlert}
        />
      </div>

      <div hidden={page !== "ai"}>
        <AiInsights
          active={page === "ai"}
          revision={aiRevision}
          selectedDatasetId={selectedDatasetId}
          onSelectDataset={setSelectedDatasetId}
          onDataChanged={handleAnalyticsDataChanged}
          page={page}
          onSelectPage={setPage}
          health={health}
          alertBanner={connectionAlert}
        />
      </div>

      <div hidden={page !== "database"}>
        <RoamFrame
          page={page}
          onSelectPage={setPage}
          health={health}
          left={databaseLeftStage}
          right={
            <DatabaseResults
              active={page === "database"}
              revision={dbRevision}
              selectedDatasetId={selectedDatasetId}
              onSelectDataset={setSelectedDatasetId}
              onDataChanged={handleDatabaseDataChanged}
            />
          }
        />
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
