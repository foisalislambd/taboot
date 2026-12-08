import { useState } from "react";
import type { ProjectFiles, TabootSession } from "@taboot/kernel";
import { runAgent, type AiMessage, type AiSettings } from "../lib/ai";
import { loadJSON, loadString, saveJSON, saveString } from "../lib/storage";

interface Props {
  session: TabootSession;
  files: ProjectFiles;
  onFilesChanged: () => void;
}

const DEFAULT_AI: AiSettings = {
  endpoint: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  apiKey: "",
};

export default function AiPanel({ session, files, onFilesChanged }: Props) {
  const [settings, setSettings] = useState<AiSettings>(() => ({
    ...DEFAULT_AI,
    ...loadJSON<Partial<AiSettings>>("ai.v1", {}),
    apiKey: loadString("ai.key"),
  }));
  const [showSettings, setShowSettings] = useState(false);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [running, setRunning] = useState(false);

  const hasKey = settings.apiKey.trim().length > 0;

  const update = (patch: Partial<AiSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveJSON("ai.v1", { endpoint: next.endpoint, model: next.model });
    saveString("ai.key", next.apiKey);
  };

  const send = async () => {
    const prompt = draft.trim();
    if (!prompt || running || !hasKey) return;
    setDraft("");
    setRunning(true);
    const history = messages;
    setMessages((prev) => [...prev, { role: "user", text: prompt }]);
    try {
      await runAgent({
        settings,
        session,
        files,
        prompt,
        history,
        onMessage: (message) => {
          setMessages((prev) => [...prev, message]);
          if (message.role === "tool" && message.text.startsWith("write_file")) onFilesChanged();
        },
      });
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        { role: "error", text: error instanceof Error ? error.message : String(error) },
      ]);
    } finally {
      onFilesChanged();
      setRunning(false);
    }
  };

  return (
    <div className="ai">
      <div className="pane-head">
        <span>AI coding panel</span>
        <button type="button" className="mini" onClick={() => setShowSettings((v) => !v)}>
          {hasKey ? "Key set" : "Add API key"}
        </button>
      </div>

      {showSettings && (
        <div className="ai-settings">
          <label>
            Endpoint (OpenAI-compatible)
            <input
              type="url"
              value={settings.endpoint}
              onChange={(e) => update({ endpoint: e.target.value })}
              placeholder="https://api.openai.com/v1"
            />
          </label>
          <label>
            Model
            <input
              type="text"
              value={settings.model}
              onChange={(e) => update({ model: e.target.value })}
              placeholder="gpt-4o-mini"
            />
          </label>
          <label>
            API key (kept only in this browser's local storage)
            <input
              type="password"
              value={settings.apiKey}
              onChange={(e) => update({ apiKey: e.target.value })}
              placeholder="sk-…"
              autoComplete="off"
            />
          </label>
          {settings.endpoint.startsWith("http://") &&
            !/^http:\/\/(localhost|127\.0\.0\.1)([:/]|$)/.test(settings.endpoint) && (
              <p className="pane-note warn-note">
                Warning: this endpoint is plain http:// — your API key would be sent unencrypted.
                Use https:// (or a localhost endpoint for a local model).
              </p>
            )}
        </div>
      )}

      {!hasKey && !showSettings && (
        <p className="pane-note">
          Bring your own key: add an OpenAI-compatible API key and the AI can write files and run
          commands in the guest for you. Your key never leaves this device except to the endpoint
          you configure. Without a key this panel does nothing — Taboot does not ship a shared key
          or simulate answers.
        </p>
      )}

      <div className="ai-messages">
        {messages.map((message, i) => (
          <div key={i} className={`ai-msg ${message.role}`}>
            <span className="ai-role">{message.role}</span>
            <pre>{message.text}</pre>
          </div>
        ))}
        {messages.length === 0 && hasKey && (
          <p className="pane-note">Try: “Build a small todo app in Python and run it.”</p>
        )}
      </div>

      <div className="ai-input">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Describe what the AI should build"
          placeholder={hasKey ? "Describe what to build…" : "Add an API key first"}
          disabled={!hasKey || running}
          rows={3}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
          }}
        />
        <button type="button" className="primary" onClick={() => void send()} disabled={!hasKey || running || !draft.trim()}>
          {running ? "Working…" : "Send"}
        </button>
      </div>
    </div>
  );
}
