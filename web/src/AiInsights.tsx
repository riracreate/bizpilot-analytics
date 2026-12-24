import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Database,
  FileUp,
  LoaderCircle,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { CsvUpload } from "./CsvUpload";

type Dataset = { id: number; name: string; currency: string };
type DatabaseReport = {
  schema_ready: boolean;
  missing_tables: string[];
  datasets: Dataset[];
};

type RAGSource = {
  key: string;
  title: string;
  summary: string;
  records: Record<string, string>[];
};

type AIChatResponse = {
  dataset: Dataset | null;
  question: string;
  answer: string;
  intents: string[];
  provider: string;
  model: string;
  used_external_llm: boolean;
  note: string | null;
  sources: RAGSource[];
};

type ChatMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  provider?: string;
  model?: string;
  usedExternalLlm?: boolean;
  note?: string | null;
  sources?: RAGSource[];
};

const STARTER_PROMPTS = [
  "What is my total revenue, order count, and average order value?",
  "What are my top products and leading category?",
  "How is daily revenue trending and which day peaked?",
  "What is the 7-day sales forecast and top product outlook?",
  "Predict my revenue for the next 30 days.",
];

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : `Request failed (HTTP ${response.status}).`);
  }
  return response.json();
}

function providerBadge(provider?: string, model?: string) {
  if (!provider) return "RAG";
  if (provider === "openai") return `OpenAI · ${model}`;
  if (provider === "groq") return `Groq · ${model}`;
  if (provider === "local") return `Local LLM · ${model}`;
  return "Grounded Local RAG";
}

// Safely render **bold** spans and simple bullet lists without using dangerouslySetInnerHTML.
function renderInlineBold(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4
      ? <strong key={idx}>{part.slice(2, -2)}</strong>
      : <span key={idx}>{part}</span>
  );
}

function renderAnswer(text: string): ReactNode {
  const blocks = text.split(/\n{2,}/);
  return blocks.map((block, bIdx) => {
    const lines = block.split("\n").filter(Boolean);
    const listLines = lines.filter(line => line.trim().startsWith("- "));
    if (listLines.length > 0 && listLines.length === lines.length) {
      return (
        <ul className="ai-list" key={bIdx}>
          {listLines.map((line, lIdx) => (
            <li key={lIdx}>{renderInlineBold(line.trim().slice(2))}</li>
          ))}
        </ul>
      );
    }
    if (listLines.length > 0) {
      const heading = lines[0];
      const bullets = lines.slice(1).filter(line => line.trim().startsWith("- "));
      return (
        <div className="ai-block" key={bIdx}>
          <p>{renderInlineBold(heading)}</p>
          <ul className="ai-list">
            {bullets.map((line, lIdx) => (
              <li key={lIdx}>{renderInlineBold(line.trim().slice(2))}</li>
            ))}
          </ul>
        </div>
      );
    }
    return <p className="ai-paragraph" key={bIdx}>{renderInlineBold(block)}</p>;
  });
}

export function AiInsights({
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
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [expandedSources, setExpandedSources] = useState<Record<number, boolean>>({});
  const [input, setInput] = useState("");
  const [showUpload, setShowUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [loadingDb, setLoadingDb] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const nextMsgId = useRef(1);
  const dbRequest = useRef(0);
  const lastDatasetRef = useRef<number | undefined>(selectedDatasetId);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  async function loadDatasets() {
    const requestId = ++dbRequest.current;
    setLoadingDb(true);
    setError("");
    try {
      const status = await request<DatabaseReport>("/api/database");
      if (requestId !== dbRequest.current) return;
      setDatabase(status);
      if (status.schema_ready && status.datasets.length > 0 && selectedDatasetId === undefined) {
        lastDatasetRef.current = status.datasets[0].id;
        onSelectDataset(status.datasets[0].id);
      }
    } catch (cause) {
      if (requestId !== dbRequest.current) return;
      setError(cause instanceof Error ? cause.message : "Could not load datasets from the API.");
    } finally {
      if (requestId === dbRequest.current) setLoadingDb(false);
    }
  }

  useEffect(() => {
    if (!active) return;
    if (selectedDatasetId !== lastDatasetRef.current) {
      lastDatasetRef.current = selectedDatasetId;
      // Start a clean chat context when switching datasets so prior currency/metrics aren't mixed.
      setMessages([]);
      setExpandedSources({});
    }
    void loadDatasets();
    return () => { dbRequest.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, revision, selectedDatasetId]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages, sending]);

  async function sendQuestion(rawQuestion: string) {
    const question = rawQuestion.trim();
    if (!question || sending) return;

    const activeDatasetId = selectedDatasetId ?? database?.datasets[0]?.id;
    const history = messages.slice(-6).map(msg => ({ role: msg.role, content: msg.content }));

    const userMsg: ChatMessage = {
      id: nextMsgId.current++,
      role: "user",
      content: question,
    };
    setMessages(prev => [...prev, userMsg]);
    setInput("");
    setError("");
    setNotice("");
    setSending(true);

    try {
      // RAG request: FastAPI retrieves SQL summaries/forecasts, augments the prompt, and returns answer + sources.
      const reply = await request<AIChatResponse>("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question,
          dataset_id: activeDatasetId,
          history,
        }),
      });
      const assistantMsg: ChatMessage = {
        id: nextMsgId.current++,
        role: "assistant",
        content: reply.answer,
        provider: reply.provider,
        model: reply.model,
        usedExternalLlm: reply.used_external_llm,
        note: reply.note,
        sources: reply.sources,
      };
      setMessages(prev => [...prev, assistantMsg]);
    } catch (cause) {
      const detail = cause instanceof Error && cause.name !== "TimeoutError" && cause.name !== "TypeError"
        ? cause.message : "Could not reach the AI chat endpoint. Check the local stack and retry.";
      setError(detail);
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void sendQuestion(input);
  }

  async function handleSeed() {
    setSeeding(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ dataset: Dataset }>("/api/database/seed", { method: "POST" });
      setMessages([]);
      setNotice("Sample data loaded. Ask BizPilot AI about revenue, top products, trends, or forecasts.");
      onDataChanged(result.dataset.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not seed sample data.");
    } finally {
      setSeeding(false);
    }
  }

  function handleCsvImported(datasetId: number) {
    setMessages([]);
    setExpandedSources({});
    setNotice(`CSV imported into dataset #${datasetId}. AI Insights is now grounded in your new dataset.`);
    onDataChanged(datasetId);
  }

  function toggleSourcePanel(msgId: number) {
    setExpandedSources(prev => ({ ...prev, [msgId]: !prev[msgId] }));
  }

  const lastAssistant = [...messages].reverse().find(m => m.role === "assistant");

  return (
    <div className="analytics-page" aria-busy={loadingDb || sending || seeding}>
      <div className="heading flex flex-wrap items-center justify-between gap-4">
        <div>
          <small>Phase 06 / GenAI &amp; RAG</small>
          <h1>AI insights</h1>
          <p className="page-subtitle">
            Ask plain-English questions grounded in live PostgreSQL metrics and forecasts (RAG).
          </p>
        </div>
        <div className="database-actions">
          {messages.length > 0 && (
            <button
              className="secondary"
              type="button"
              disabled={sending}
              onClick={() => { setMessages([]); setExpandedSources({}); setError(""); }}
            >
              <Trash2 size={15} />Clear chat
            </button>
          )}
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
            disabled={sending || seeding}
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
                : "No sales datasets are loaded for AI analysis yet."}
            </strong>
            <p>
              Seed the fictional sample dataset or upload a sales CSV so the RAG retriever can ground answers in real numbers.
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
          {/* Dataset & RAG Pipeline Context Bar */}
          <section className="analytics-toolbar" aria-label="AI context controls">
            <div className="toolbar-group">
              <label className="filter-field dataset-field">
                <span>Active dataset for RAG retrieval</span>
                <select
                  value={selectedDatasetId ?? database?.datasets[0]?.id ?? ""}
                  disabled={sending || uploading || !database?.datasets.length}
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

              <div className="rag-status-box">
                <span className="rag-badge">
                  <Sparkles size={13} />
                  {lastAssistant
                    ? providerBadge(lastAssistant.provider, lastAssistant.model)
                    : "RAG Ready · OpenAI / Groq / Local / Fallback"}
                </span>
              </div>
            </div>

            <div className="toolbar-meta">
              <span className="data-note">
                RAG flow: <strong>1. Route question</strong> → <strong>2. Retrieve SQL summaries &amp; forecasts</strong> →{" "}
                <strong>3. Augment prompt</strong> → <strong>4. Generate &amp; cite data</strong>
              </span>
            </div>
          </section>

          {/* Main Chat Panel */}
          <section className="panel ai-chat-panel" aria-label="AI Insights chat">
            <div className="ai-transcript">
              {messages.length === 0 ? (
                <div className="ai-welcome">
                  <span className="kpi-icon kpi-icon-purple"><Sparkles size={20} /></span>
                  <h2>Ask BizPilot AI about your sales</h2>
                  <p>
                    Every answer retrieves exact server-calculated metrics from PostgreSQL first, then shows
                    the supporting data sources right underneath.
                  </p>
                  <div className="prompt-chips" aria-label="Suggested questions">
                    {STARTER_PROMPTS.map(prompt => (
                      <button
                        key={prompt}
                        type="button"
                        className="prompt-chip"
                        disabled={sending}
                        onClick={() => void sendQuestion(prompt)}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="ai-messages" role="log" aria-live="polite">
                  {messages.map(msg => {
                    const isOpen = Boolean(expandedSources[msg.id]);
                    return (
                      <article
                        key={msg.id}
                        className={`ai-message ${msg.role === "user" ? "ai-message-user" : "ai-message-assistant"}`}
                      >
                        {msg.role === "user" ? (
                          <div className="ai-bubble-user">{msg.content}</div>
                        ) : (
                          <div className="ai-bubble-assistant">
                            <div className="ai-bubble-meta">
                              <span className="ai-sender"><Sparkles size={14} />BizPilot AI</span>
                              <span className={`ai-provider-pill ${msg.usedExternalLlm ? "is-live" : ""}`}>
                                {providerBadge(msg.provider, msg.model)}
                              </span>
                            </div>

                            <div className="ai-answer-body">{renderAnswer(msg.content)}</div>

                            {msg.note && <p className="ai-note">{msg.note}</p>}

                            {msg.sources && msg.sources.length > 0 && (
                              <div className="ai-sources">
                                <button
                                  type="button"
                                  className="ai-sources-toggle"
                                  aria-expanded={isOpen}
                                  onClick={() => toggleSourcePanel(msg.id)}
                                >
                                  <Database size={13} />
                                  <span>
                                    Data used ({msg.sources.length}{" "}
                                    {msg.sources.length === 1 ? "source" : "sources"}:{" "}
                                    {msg.sources.map(s => s.title).join(", ")})
                                  </span>
                                  {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                </button>

                                {isOpen && (
                                  <div className="ai-sources-list">
                                    {msg.sources.map(source => (
                                      <div className="ai-source-card" key={source.key}>
                                        <div className="ai-source-head">
                                          <strong>{source.title}</strong>
                                          <span>{source.summary}</span>
                                        </div>
                                        {source.records.length > 0 && (
                                          <div className="ai-source-records">
                                            {source.records.map((rec, rIdx) => (
                                              <div className="ai-record-row" key={rIdx}>
                                                {Object.entries(rec).map(([key, val]) => (
                                                  <span key={key}>
                                                    <small>{key}</small>
                                                    <b>{val}</b>
                                                  </span>
                                                ))}
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}

                  {sending && (
                    <div className="ai-thinking" role="status">
                      <LoaderCircle size={15} className="animate-spin" />
                      Retrieving SQL context and generating answer…
                    </div>
                  )}
                  <div ref={transcriptEndRef} />
                </div>
              )}
            </div>

            {/* Quick follow-up chips once chat has started */}
            {messages.length > 0 && (
              <div className="ai-quick-row">
                {STARTER_PROMPTS.slice(0, 4).map(prompt => (
                  <button
                    key={prompt}
                    type="button"
                    className="prompt-chip prompt-chip-sm"
                    disabled={sending}
                    onClick={() => void sendQuestion(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            {/* Chat Input Composer */}
            <form className="ai-composer" onSubmit={handleSubmit}>
              <input
                type="text"
                value={input}
                maxLength={1000}
                disabled={sending || loadingDb}
                aria-label="Ask a question about your sales data"
                placeholder="Ask about revenue, top products, category share, trends, or 7/30-day forecasts…"
                onChange={event => setInput(event.target.value)}
              />
              <button
                className="action"
                type="submit"
                disabled={sending || loadingDb || !input.trim()}
              >
                {sending ? <LoaderCircle size={15} className="animate-spin" /> : <Send size={15} />}
                Ask AI
              </button>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
