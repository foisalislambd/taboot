import { useMemo, useState, type MouseEvent } from "react";

interface Props {
  files: string[];
  active: string | null;
  onSelect: (path: string) => void;
  onNew: (dir?: string) => void;
  onNewFolder: (dir?: string) => void;
  onRename: (path: string) => void;
  onDelete: (path: string) => void;
  onMove: (path: string, next: string) => void;
  onDropExternal: (transfer: DataTransfer) => void;
  onCopyPath: (path: string) => void;
}

interface DirNode {
  name: string;
  path: string;
  dirs: DirNode[];
  files: string[];
}

const EXT_COLOR: Record<string, string> = {
  py: "#3572A5",
  js: "#cbcb41",
  mjs: "#cbcb41",
  jsx: "#61dafb",
  ts: "#519aba",
  tsx: "#519aba",
  vue: "#42b883",
  svelte: "#ff3e00",
  html: "#e37933",
  css: "#519aba",
  json: "#cbcb41",
  md: "#519aba",
  go: "#00add8",
  lua: "#000080",
  sh: "#4eaa25",
  awk: "#4eaa25",
  ejs: "#a074c4",
  svg: "#a074c4",
  png: "#a074c4",
};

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

function fileColor(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return EXT_COLOR[ext] ?? "#cccccc";
}

interface MenuState {
  x: number;
  y: number;
  path: string;
  dir: boolean;
}

function Folder({
  node,
  depth,
  active,
  open,
  toggle,
  onSelect,
  onMenu,
  onMove,
}: {
  node: DirNode;
  depth: number;
  active: string | null;
  open: ReadonlySet<string>;
  toggle: (path: string) => void;
  onSelect: (path: string) => void;
  onMenu: (event: MouseEvent, path: string, dir: boolean) => void;
  onMove: (path: string, next: string) => void;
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
              style={{ paddingLeft: `${0.45 + depth * 0.7}rem` }}
              aria-expanded={expanded}
              onClick={() => toggle(dir.path)}
              onContextMenu={(event) => onMenu(event, dir.path, true)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const path = event.dataTransfer.getData("text/taboot-path");
                if (!path || path === dir.path || path.startsWith(dir.path + "/")) return;
                const name = path.split("/").pop() ?? path;
                onMove(path, `${dir.path}/${name}`);
              }}
            >
              <span className={`codicon ${expanded ? "codicon-folder-opened" : "codicon-folder"}`} aria-hidden="true" />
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
                  onMenu={onMenu}
                  onMove={onMove}
                />
              </ul>
            )}
          </li>
        );
      })}
      {node.files.map((file) => {
        const name = file.split("/").pop() ?? file;
        return (
          <li
            key={file}
            className={file === active ? "row active" : "row"}
            draggable
            onDragStart={(event) => event.dataTransfer.setData("text/taboot-path", file)}
          >
            <button
              type="button"
              className="file-name"
              style={{ paddingLeft: `${0.45 + depth * 0.7}rem` }}
              onClick={() => onSelect(file)}
              onContextMenu={(event) => onMenu(event, file, false)}
            >
              <span className="file-glyph" style={{ color: fileColor(name) }} aria-hidden="true">
                {name.slice(0, 1).toUpperCase()}
              </span>
              {name}
            </button>
          </li>
        );
      })}
    </>
  );
}

export default function FileTree({ files, active, onSelect, onNew, onNewFolder, onRename, onDelete, onMove, onDropExternal, onCopyPath }: Props) {
  const tree = useMemo(() => buildTree(files), [files]);
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(files.map((file) => file.split("/").slice(0, -1).filter(Boolean).join("/")).filter(Boolean)),
  );
  const [menu, setMenu] = useState<MenuState | null>(null);

  const toggle = (path: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const onMenu = (event: MouseEvent, path: string, dir: boolean) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, path, dir });
  };

  return (
    <div
      className="filetree"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer.files.length > 0 || event.dataTransfer.items.length > 0) onDropExternal(event.dataTransfer);
      }}
      onClick={() => setMenu(null)}
    >
      <div className="pane-head">
        <span>Explorer</span>
        <span>
          <button type="button" className="icon-btn" title="New file" aria-label="New file" onClick={() => onNew()}>
            <span className="codicon codicon-new-file" aria-hidden="true" />
          </button>
          <button type="button" className="icon-btn" title="New folder" aria-label="New folder" onClick={() => onNewFolder()}>
            <span className="codicon codicon-new-folder" aria-hidden="true" />
          </button>
        </span>
      </div>
      <ul className="file-list">
        <Folder node={tree} depth={0} active={active} open={open} toggle={toggle} onSelect={onSelect} onMenu={onMenu} onMove={onMove} />
        {files.length === 0 && <li className="empty">No files yet. Drop a folder or a zip here.</li>}
      </ul>
      {menu && (
        <div className="context-menu" style={{ left: menu.x, top: menu.y }} role="menu">
          {menu.dir && (
            <>
              <button type="button" role="menuitem" onClick={() => onNew(menu.path)}>New file</button>
              <button type="button" role="menuitem" onClick={() => onNewFolder(menu.path)}>New folder</button>
            </>
          )}
          <button type="button" role="menuitem" onClick={() => onRename(menu.path)}>Rename</button>
          <button type="button" role="menuitem" onClick={() => onCopyPath(menu.path)}>Copy path</button>
          <button type="button" role="menuitem" onClick={() => onDelete(menu.path)}>Delete</button>
        </div>
      )}
    </div>
  );
}
