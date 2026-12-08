interface Props {
  files: string[];
  active: string | null;
  onSelect: (path: string) => void;
  onNew: () => void;
  onDelete: (path: string) => void;
}

export default function FileTree({ files, active, onSelect, onNew, onDelete }: Props) {
  return (
    <div className="filetree">
      <div className="pane-head">
        <span>Project files</span>
        <button type="button" className="mini" title="New file" onClick={onNew}>
          + New
        </button>
      </div>
      <ul>
        {files.map((path) => (
          <li key={path} className={path === active ? "row active" : "row"}>
            <button type="button" className="file-name" onClick={() => onSelect(path)}>
              {path}
            </button>
            <button
              type="button"
              className="mini danger"
              title={`Delete ${path}`}
              aria-label={`Delete ${path}`}
              onClick={() => onDelete(path)}
            >
              ×
            </button>
          </li>
        ))}
        {files.length === 0 && <li className="empty">No files yet — pick a template or create one.</li>}
      </ul>
      <p className="pane-note">Files live in the guest at <code>/work</code> and are saved on this device.</p>
    </div>
  );
}
