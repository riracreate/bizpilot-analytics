import { ReactNode } from "react";
import {
  ArrowUpRight,
  BarChart3,
  Database,
  RefreshCw,
  Sparkles,
  TrendingUp,
} from "lucide-react";

export type Page = "analytics" | "forecast" | "ai" | "database";

export const NAV_ITEMS: { id: Page; label: string; shortcut: string; Icon: typeof BarChart3 }[] = [
  { id: "analytics", label: "Analytics", shortcut: "1", Icon: BarChart3 },
  { id: "forecast", label: "Forecasting", shortcut: "2", Icon: TrendingUp },
  { id: "ai", label: "AI Insights", shortcut: "3", Icon: Sparkles },
  { id: "database", label: "Data & CSV", shortcut: "4", Icon: Database },
];

export type SystemHealth = {
  ok: boolean;
  checking: boolean;
  databaseName: string;
  ms: number | null;
  time: string | null;
  onRefresh: () => void;
};

/**
 * Shared split-screen desktop frame inspired by the Roam Dribbble aesthetic:
 * - Left (~62%): Moody dark atmospheric topographic canvas with floating frosted-glass dock
 * - Center seam: Minimal vertical capsule handle
 * - Right (~38%): Matte warm stone/putty inspector panel (#E3E2DD)
 */
export function RoamFrame({
  page,
  onSelectPage,
  health,
  left,
  right,
}: {
  page: Page;
  onSelectPage: (page: Page) => void;
  health: SystemHealth;
  left: ReactNode;
  right: ReactNode;
}) {
  return (
    <div className="roam-backdrop">
      <div className="roam-window">
        {/* LEFT: Dark Atmospheric Command Stage */}
        <section className="roam-stage" aria-label="Primary workspace">
          {/* Subtle atmospheric topographic contour lines echoing dark terrain */}
          <svg
            className="roam-topo"
            viewBox="0 0 900 760"
            fill="none"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden="true"
          >
            <path
              d="M-40 580 C 120 480, 220 620, 390 460 C 520 340, 620 440, 770 280 C 840 210, 910 220, 960 160"
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="1.4"
            />
            <path
              d="M-60 660 C 140 530, 280 680, 450 510 C 590 370, 690 470, 860 320"
              stroke="rgba(255,255,255,0.05)"
              strokeWidth="1.2"
            />
            <path
              d="M-30 430 C 140 310, 250 420, 400 260 C 520 130, 670 210, 880 70"
              stroke="rgba(255,255,255,0.05)"
              strokeWidth="1.1"
            />
            <path
              d="M120 790 C 260 650, 370 670, 520 530 C 660 400, 760 450, 940 350"
              stroke="rgba(245,183,59,0.08)"
              strokeWidth="1.4"
              strokeDasharray="6 6"
            />
            <ellipse cx="220" cy="240" rx="230" ry="150" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
            <ellipse cx="220" cy="240" rx="150" ry="95" stroke="rgba(255,255,255,0.04)" strokeWidth="1" />
            <ellipse cx="690" cy="560" rx="240" ry="145" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
          </svg>

          {/* Top Floating Glass Bar */}
          <header className="roam-topbar">
            <div className="roam-wordmark">
              <strong>BizPilot</strong>
            </div>

            {/* Floating Frosted-Glass Circular Navigation Dock */}
            <nav className="roam-dock" aria-label="Primary">
              {NAV_ITEMS.map(({ id, label, shortcut, Icon }) => {
                const active = page === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className={`dock-btn ${active ? "is-active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    aria-label={`${label} (Shortcut ${shortcut})`}
                    title={`${label} (${shortcut})`}
                    onClick={() => onSelectPage(id)}
                  >
                    <Icon size={17} strokeWidth={active ? 2.2 : 1.8} />
                    <span className="dock-label">{label}</span>
                    {active && <span className="dock-dot" aria-hidden="true" />}
                  </button>
                );
              })}
            </nav>

            {/* Right Floating Circular Glass Utilities */}
            <div className="roam-stage-actions">
              <button
                type="button"
                className="glass-circle"
                onClick={health.onRefresh}
                disabled={health.checking}
                title="Refresh system health & data"
                aria-label="Refresh system health and data"
              >
                <RefreshCw size={15} className={health.checking ? "animate-spin" : ""} />
              </button>
              <a
                className="glass-circle"
                href="/docs"
                target="_blank"
                rel="noreferrer"
                title="OpenAPI Docs"
                aria-label="OpenAPI Docs"
              >
                <ArrowUpRight size={16} />
              </a>
            </div>
          </header>

          {/* Main Left Stage Content */}
          <div className="roam-stage-body">{left}</div>

          {/* Bottom-Left Floating Dark-Glass Live Status Pill (echoing Roam's "86 m left" pill) */}
          <div className="roam-stage-foot">
            <button
              type="button"
              className="status-capsule"
              onClick={health.onRefresh}
              title="Click to re-check database connectivity"
            >
              <span className={`live-dot ${health.ok ? "is-ok" : health.checking ? "is-loading" : "is-err"}`} />
              <span>
                {health.checking
                  ? "Checking stack…"
                  : health.ok
                    ? `${health.databaseName} live · ${health.ms ?? 0} ms`
                    : "Connection offline"}
              </span>
            </button>
            <span className="kbd-hint">Keys 1–4 switch views</span>
          </div>
        </section>

        {/* RIGHT: Matte Warm Putty / Stone Inspector Panel (#E3E2DD) */}
        <aside className="roam-panel" aria-label="Inspector and controls">
          <div className="roam-seam-handle" aria-hidden="true" />
          <div className="roam-panel-body">{right}</div>
        </aside>
      </div>
    </div>
  );
}
