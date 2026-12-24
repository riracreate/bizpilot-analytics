import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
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
import { Page, RoamFrame, SystemHealth } from "./RoamFrame";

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
  { tag: "KPIs", short: "Revenue & AOV", text: "What is my total revenue, order count, and average order value?" },
  { tag: "Products", short: "Top sellers & mix", text: "What are my top products and leading category?" },
  { tag: "Trend", short: "Daily peak", text: "How is daily revenue trending and which day peaked?" },
  { tag: "Forecast", short: "30-day outlook", text: "What is the 30-day sales forecast and top product outlook?" },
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
  if (!provider) return "RAG Ready";
  if (provider === "openai") return `OpenAI · ${model}`;
  if (provider === "groq") return `Groq · ${model}`;
  if (provider === "local") return `Local LLM · ${model}`;
  return "Grounded Local RAG";
}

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
      setNotice("Sample data loaded. Ask BizPilot AI anything below.");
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
    setShowUpload(false);
    setNotice(`CSV imported into dataset #${datasetId}. AI Insights updated.`);
    onDataChanged(datasetId);
  }

  function toggleSourcePanel(msgId: number) {
    setExpandedSources(prev => ({ ...prev, [msgId]: !prev[msgId] }));
  }

  const isEmptyDb = Boolean(database && (!database.schema_ready || database.datasets.length === 0));
  const lastAssistant = [...messages].reverse().find(m => m.role === "assistant");

  const leftStage = (
    <div className="stage-stack stage-chat-fill view-stage" aria-busy={loadingDb || sending || seeding}>
      {alertBanner}
      {error && <div className="problem-dark" role="alert"><CircleAlert size={17} />{error}</div>}
      {notice && <div className="notice-dark reveal-card" role="status"><i />{notice}</div>}

      <div className="stage-heading-row">
        <div>
          <h1 className="stage-title">AI SQL Analyst</h1>
          <p className="stage-sub">Ask plain-English questions grounded in live PostgreSQL metrics</p>
        </div>
        {messages.length > 0 && (
          <button
            className="glass-pill-btn"
            type="button"
            disabled={sending}
            onClick={() => { setMessages([]); setExpandedSources({}); setError(""); }}
          >
            <Trash2 size={13} />Clear chat
          </button>
        )}
      </div>

      {isEmptyDb ? (
        <section className="callout-white reveal-card">
          <div className="callout-top">
            <div>
              <h2>No dataset for RAG retrieval</h2>
              <p className="callout-sub">Seed sample data or import a CSV so the AI can query exact SQL figures.</p>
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
        <section className="stage-chat-box stagger-1" aria-label="AI Insights conversation">
          <div className="roam-transcript">
            {messages.length === 0 ? (
              <div className="roam-ai-welcome">
                <div className="ai-amber-orb"><Sparkles size={22} /></div>
                <h2>Ask anything about your sales</h2>
                <p>
                  Select a quick question card on the right or type your own prompt below.
                  Every answer cites the exact SQL summaries retrieved from PostgreSQL.
                </p>
              </div>
            ) : (
              <div className="ai-messages" role="log" aria-live="polite">
                {messages.map(msg => {
                  const isOpen = Boolean(expandedSources[msg.id]);
                  return (
                    <article
                      key={msg.id}
                      className={`ai-message msg-enter ${msg.role === "user" ? "ai-message-user" : "ai-message-assistant"}`}
                    >
                      {msg.role === "user" ? (
                        <div className="roam-bubble-user">{msg.content}</div>
                      ) : (
                        <div className="roam-bubble-ai">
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
                                <div className="ai-sources-list reveal-card">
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
                  <div className="roam-thinking" role="status">
                    <span className="thinking-dots" aria-hidden="true"><i /><i /><i /></span>
                    Retrieving SQL context and synthesizing answer…
                  </div>
                )}
                <div ref={transcriptEndRef} />
              </div>
            )}
          </div>

          {/* Floating Crisp-White Capsule Composer Bar */}
          <form className="roam-composer" onSubmit={handleSubmit}>
            <input
              type="text"
              value={input}
              maxLength={1000}
              disabled={sending || loadingDb}
              aria-label="Ask a question about your sales data"
              placeholder="Ask about revenue, top products, category share, or 7/30-day forecasts…"
              onChange={event => setInput(event.target.value)}
            />
            <button
              className="composer-send-btn"
              type="submit"
              disabled={sending || loadingDb || !input.trim()}
              aria-label="Ask AI"
            >
              {sending ? <LoaderCircle size={15} className="animate-spin" /> : <Send size={15} />}
              <span>Ask AI</span>
            </button>
          </form>
        </section>
      )}
    </div>
  );

  const rightPanel = (
    <div className="panel-stack view-stage">
      <div className="panel-topbar">
        <label className="white-pill-select" aria-label="Active dataset for RAG retrieval">
          <Database size={15} />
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

        <button
          type="button"
          className="white-circle-btn"
          title="Upload CSV"
          aria-label="Upload CSV"
          onClick={() => setShowUpload(open => !open)}
        >
          {showUpload ? <X size={16} /> : <FileUp size={16} />}
        </button>

        {messages.length > 0 && (
          <button
            type="button"
            className="dark-circle-btn"
            title="Clear chat"
            aria-label="Clear chat"
            onClick={() => { setMessages([]); setExpandedSources({}); setError(""); }}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>

      {showUpload && (
        <div className="panel-white-card reveal-card">
          <CsvUpload
            disabled={sending || seeding}
            onBusyChange={setUploading}
            onImported={handleCsvImported}
          />
        </div>
      )}

      <div className="panel-entity-head">
        <div>
          <h2 className="panel-title">RAG Engine</h2>
          <div className="entity-badges">
            <span className="amber-id-pill">
              {lastAssistant ? providerBadge(lastAssistant.provider, lastAssistant.model) : "OpenAI · Groq · Local"}
            </span>
          </div>
        </div>
      </div>

      {/* Crisp White Floating RAG Flow Card */}
      <section className="panel-white-card stagger-2">
        <div className="white-card-top">
          <span className="white-card-label">Retrieval flow</span>
          <span className="time-pill">
            {lastAssistant?.sources ? `${lastAssistant.sources.length} sources` : "Read-only SQL"}
          </span>
        </div>

        <div className="timeline-track mt-3" aria-hidden="true">
          <span className="tl-dot" />
          <span className="tl-line" />
          <span className="tl-badge"><Sparkles size={12} /></span>
          <span className="tl-line" />
          <span className="tl-dot" />
        </div>

        <div className="runrate-endpoints">
          <div>
            <small>Step 1–2</small>
            <strong>Route → SQL</strong>
          </div>
          <div className="text-right">
            <small>Step 3–4</small>
            <strong>Prompt → Cite</strong>
          </div>
        </div>
      </section>

      {/* Stacked Matte Charcoal Quick-Question Cards */}
      <div className="journeys-header">
        <div className="journeys-title">
          <h3>Quick questions</h3>
          <span>{STARTER_PROMPTS.length}</span>
        </div>
      </div>

      <div className="charcoal-stack">
        {STARTER_PROMPTS.map(({ tag, short, text }) => (
          <button
            key={text}
            type="button"
            className="charcoal-card charcoal-prompt-card stagger-3"
            disabled={sending || isEmptyDb}
            onClick={() => void sendQuestion(text)}
          >
            <div className="cc-left">
              <span className="cc-rank">{tag}</span>
              <span className="cc-cat">{short}</span>
            </div>
            <div className="cc-prompt-body">
              <p>{text}</p>
              <span className="cc-arrow"><ArrowRight size={14} /></span>
            </div>
          </button>
        ))}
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
