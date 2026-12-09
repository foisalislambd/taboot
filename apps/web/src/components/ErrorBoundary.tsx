import { Component, type ReactNode } from "react";
import { describeProblem, reportGlobalProblem } from "../lib/problems";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Last resort when a render throws. The message is the same shape as the Problems panel. */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error): void {
    reportGlobalProblem("app", error.stack || error.message);
  }

  render(): ReactNode {
    const error = this.state.error;
    if (!error) return this.props.children;
    const problem = describeProblem("app", error);
    return (
      <div className="boot">
        <div className="boot-card" role="alert">
          <h1>{problem.title}</h1>
          <p className="boot-status warn">{problem.hint}</p>
          <pre className="boot-error">{problem.detail}</pre>
          <button type="button" className="primary" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button type="button" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
