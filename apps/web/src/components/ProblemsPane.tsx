export interface ProblemItem {
  id: string;
  title: string;
  detail: string;
  hint: string;
  retry: boolean;
}

interface Props {
  problems: ProblemItem[];
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
  onClear: () => void;
}

/** VS Code-style Problems list. The original error is the detail, not the headline. */
export default function ProblemsPane({ problems, onRetry, onDismiss, onClear }: Props) {
  return (
    <div className="problems">
      <div className="pane-head">
        <span>Problems {problems.length > 0 ? `· ${problems.length}` : ""}</span>
        <button type="button" className="mini" onClick={onClear} disabled={problems.length === 0}>
          Clear
        </button>
      </div>
      {problems.length === 0 ? (
        <p className="pane-note">No problems.</p>
      ) : (
        <ul className="problem-list">
          {problems.map((problem) => (
            <li key={problem.id}>
              <h3>{problem.title}</h3>
              <p>{problem.detail}</p>
              <p>{problem.hint}</p>
              <span className="problem-actions">
                {problem.retry && (
                  <button type="button" className="mini" onClick={() => onRetry(problem.id)}>
                    Retry
                  </button>
                )}
                <button type="button" className="mini" onClick={() => onDismiss(problem.id)}>
                  Dismiss
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
