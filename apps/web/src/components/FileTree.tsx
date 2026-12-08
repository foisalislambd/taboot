import { useMemo, useState } from "react";

interface Props {
  files: string[];
  active: string | null;
  onSelect: (path: string) => void;
  onNew: () => void;
  onRename: (path: string) => void;
  onDelete: (path: string) => void;
}

interface DirNode {
  name: string;
  path: string;
  dirs: DirNode[];
  files: string[];
}

function buildTree(files: string[]): DirNode {
  const root: DirNode = { name: "", path: "", dirs: [], files: [] };
  for (const file of files) {
    const parts = file.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i] ?? "";
      const path = parts.slice(0, i + 1).join("/");
      let child = node.dirs.find((dir) => dir.name === name);
      if (!child) {
        child = { name, path, dirs: [], files: [] };
        node.dirs.push(child);
      }
      node = child;
    }
    node.files.push(file);
  }
  return root;
}

function Folder({
  node,
  depth,
  active,
  open,
  toggle,
  onSelect,
  onRename,
  onDelete,
}: {
  node: DirNode;
  depth: number;
  active: string | null;
  open: ReadonlySet<string>;
  toggle: (path: string) => void;
  onSelect: (path: string) => void;
  onRename: (path: string) => void;
  onDelete: (path: string) => void;
}) {
  return (
    <>
      {node.dirs.map((dir) => {
        const expanded = open.has(dir.path);
        return (
          <li key={dir.path}>
            <button
              type="button"
              className="file-name folder"
              style={{ paddingLeft: `${0.6 + depth * 0.75}rem` }}
              aria-expanded={expanded}
              onClick={() => toggle(dir.path)}
            >
              <span className="twist" aria-hidden="true">
                {expanded ? "▾" : "▸"}
              </span>
              {dir.name}
            </button>
            {expanded && (
              <ul>
                <Folder
                  node={dir}
                  depth={depth + 1}
                  active={active}
                  open={open}
                  toggle={toggle}
                  onSelect={onSelect}
                  onRename={onRename}
                  onDelete={onDelete}
                />
              </ul>
            )}
          </li>
        );
      })}
      {node.files.map((file) => {
        const name = file.split("/").pop() ?? file;
        return (
          <li key={file} className={file === active ? "row active" : "row"}>
            <button
              type="button"
              className="file-name"
              style={{ paddingLeft: `${0.6 + depth * 0.75}rem` }}
              onClick={() => onSelect(file)}
            >
              {name}
            </button>
            <span className="file-actions">
              <button type="button" className="icon-btn" title={`Rename ${file}`} aria-label={`Rename ${file}`} onClick={() => onRename(file)}>
                R
              </button>
              <button type="button" className="icon-btn" title={`Delete ${file}`} aria-label={`Delete ${file}`} onClick={() => onDelete(file)}>
                ×
              </button>
            </span>
          </li>
        );
      })}
    </>
  );
}

export default function FileTree({ files, active, onSelect, onNew, onRename, onDelete }: Props) {
  const tree = useMemo(() => buildTree(files), [files]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(files.map((file) => file.split("/").slice(0, -1).filter(Boolean).join("/")).filter(Boolean)));

  const toggle = (path: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <div className="filetree">
      <div className="pane-head">
        <span>Explorer</span>
        <button type="button" className="icon-btn" title="New file" aria-label="New file" onClick={onNew}>
          +
        </button>
      </div>
      <ul className="file-list">
        <Folder
          node={tree}
          depth={0}
          active={active}
          open={open}
          toggle={toggle}
          onSelect={onSelect}
          onRename={onRename}
          onDelete={onDelete}
        />
        {files.length === 0 && <li className="empty">No files yet.</li>}
      </ul>
    </div>
  );
}
