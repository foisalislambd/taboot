export type BootPhase = "checking" | "unsupported" | "booting" | "error";

interface Props {
  phase: BootPhase;
  progress: string;
  hints: string[];
  error: string | null;
  onRetry: () => void;
}

export default function BootScreen({ phase, progress, hints, error, onRetry }: Props) {
  return (
    <div className="boot">
      <div className="boot-card">
        <div className="logo" aria-hidden="true">
          <svg width="54" height="54" viewBox="0 0 48 48" fill="none">
            <rect x="3" y="5" width="42" height="38" rx="7" stroke="#5b8cff" strokeWidth="3" />
            <path d="M3 14h42" stroke="#5b8cff" strokeWidth="3" />
            <circle cx="9.5" cy="9.5" r="1.8" fill="#5b8cff" />
            <circle cx="16" cy="9.5" r="1.8" fill="#5b8cff" />
            <path d="M13 24l8 6-8 6" stroke="#7ee0a3" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M24 37h11" stroke="#7ee0a3" strokeWidth="3.5" strokeLinecap="round" />
          </svg>
        </div>
        <h1>Taboot</h1>
        <p className="tagline">A whole Linux, booted in a browser tab.</p>

        {(phase === "checking" || phase === "booting") && (
          <>
            <div className="spinner" aria-hidden="true" />
            <p className="boot-status" role="status" aria-live="polite">
              {phase === "checking" ? "Checking your browser…" : progress || "Booting Linux…"}
            </p>
            {phase === "booting" && (
              <div className="boot-bar" aria-hidden="true">
                <span style={{ width: progress.includes("%") ? progress.replace(/.*\s(\d+)%$/, "$1%") : "35%" }} />
              </div>
            )}
            <p className="boot-note">
              The kernel and the Alpine image load once and are cached by your browser.
            </p>
          </>
        )}

        {phase === "unsupported" && (
          <>
            <p className="boot-status warn" role="alert">This browser cannot run Taboot yet.</p>
            <ul className="hints">
              {hints.map((hint) => (
                <li key={hint}>{hint}</li>
              ))}
            </ul>
          </>
        )}

        {phase === "error" && (
          <>
            <p className="boot-status warn" role="alert">{error?.split("\n").find((line) => line.trim()) || "The guest failed to boot."}</p>
            {error && <pre className="boot-error">{error}</pre>}
            <button type="button" className="primary" onClick={onRetry}>
              Try again
            </button>
          </>
        )}
      </div>
    </div>
  );
}
