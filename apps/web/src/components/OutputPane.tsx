interface Props {
  lines: string[];
  running: boolean;
  exitInfo: string | null;
  onClear: () => void;
}

export default function OutputPane({ lines, running, exitInfo, onClear }: Props) {
  return (
    <div className="output">
      <div className="pane-head">
        <span>Output {running ? "· running…" : exitInfo ? `· ${exitInfo}` : ""}</span>
        <button type="button" className="mini" onClick={onClear}>
          Clear
        </button>
      </div>
      <pre className="output-body" aria-live="polite">{lines.join("") || "Run output will appear here."}</pre>
    </div>
  );
}
