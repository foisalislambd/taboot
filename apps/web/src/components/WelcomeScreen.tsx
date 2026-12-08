import { useMemo, useState } from "react";
import { TEMPLATES, type ProjectTemplate, type TemplateGroup } from "@taboot/kernel";
import { LOGOS } from "./logos";

const LOGO_FOR: Record<string, string> = {
  python: "python",
  javascript: "javascript",
  typescript: "typescript",
  node: "node",
  express: "express",
  vite: "vite",
  "vite-react": "react",
  "vite-vue": "vue",
  "vite-svelte": "svelte",
  next: "next",
  go: "go",
  lua: "lua",
  shell: "shell",
  static: "html",
};

interface Props {
  booting: boolean;
  progress: string;
  onPick: (template: ProjectTemplate) => void;
  onClose?: () => void;
}

const GROUPS: { id: TemplateGroup | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "language", label: "Languages" },
  { id: "web", label: "Web" },
];

/** The start screen: searchable template cards. */
export default function WelcomeScreen({ booting, progress, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<TemplateGroup | "all">("all");
  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      TEMPLATES.filter((template) => {
        if (group !== "all" && template.group !== group) return false;
        if (!needle) return true;
        return `${template.name} ${template.description} ${template.mark}`.toLowerCase().includes(needle);
      }),
    [group, needle],
  );

  return (
    <div className="welcome" role="dialog" aria-label="Choose a template">
      <div className="welcome-inner">
        <header className="welcome-head">
          <p className="welcome-kicker">Taboot</p>
          <h1>Start something</h1>
          <p>Pick a language or a web app. It loads into the editor and runs in the Linux guest in this tab.</p>
          {booting && (
            <p className="boot-status" role="status">
              Booting Linux… {progress}
            </p>
          )}
        </header>
        <div className="welcome-tools">
          <input
            className="welcome-search"
            placeholder="Search templates"
            aria-label="Search templates"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="welcome-filters" role="tablist" aria-label="Template groups">
            {GROUPS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={group === item.id}
                className={group === item.id ? "active" : ""}
                onClick={() => setGroup(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          {onClose && (
            <button type="button" className="welcome-close" onClick={onClose}>
              Back to editor
            </button>
          )}
        </div>
        <div className="welcome-grid">
          {visible.map((template) => (
            <button
              key={template.id}
              type="button"
              className="template-card"
              disabled={booting}
              onClick={() => onPick(template)}
            >
              <span className={`card-mark group-${template.group}`} aria-hidden="true">
                {LOGOS[LOGO_FOR[template.id] ?? ""] ? (
                  <svg viewBox="0 0 24 24" width="22" height="22">
                    <path
                      fill={LOGOS[LOGO_FOR[template.id]!]!.color === "#ffffff" ? "currentColor" : LOGOS[LOGO_FOR[template.id]!]!.color}
                      d={LOGOS[LOGO_FOR[template.id]!]!.path}
                    />
                  </svg>
                ) : (
                  template.mark
                )}
              </span>
              <span className="card-copy">
                <strong>{template.name}</strong>
                <span>{template.description}</span>
              </span>
            </button>
          ))}
          {visible.length === 0 && <p className="pane-note">No templates match that search.</p>}
        </div>
      </div>
    </div>
  );
}
