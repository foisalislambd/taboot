import { useEffect, useMemo, useState } from "react";

interface Props {
  open: boolean;
  files: string[];
  onOpen: (path: string) => void;
  onClose: () => void;
}

/** Ctrl+P file picker. */
export default function QuickOpen({ open, files, onOpen, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
    }
  }, [open]);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return files.filter((file) => !needle || file.toLowerCase().includes(needle)).slice(0, 40);
  }, [files, query]);
  if (!open) return null;
  return (
    <div className="palette-backdrop" role="presentation" onClick={onClose}>
      <div className="palette" role="dialog" aria-label="Quick open" onClick={(event) => event.stopPropagation()}>
        <input
          autoFocus
          placeholder="Go to file"
          aria-label="Go to file"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setIndex((value) => Math.min(value + 1, matches.length - 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setIndex((value) => Math.max(value - 1, 0));
            } else if (event.key === "Enter") {
              const path = matches[index];
              if (path) onOpen(path);
            } else if (event.key === "Escape") onClose();
          }}
        />
        <ul>
          {matches.map((file, i) => (
            <li key={file}>
              <button type="button" className={i === index ? "active" : ""} onClick={() => onOpen(file)}>
                {file}
              </button>
            </li>
          ))}
          {matches.length === 0 && <li className="palette-empty">No matching file</li>}
        </ul>
      </div>
    </div>
  );
}
