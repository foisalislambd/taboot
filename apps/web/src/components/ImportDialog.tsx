import { useState } from "react";

interface Props {
  open: boolean;
  onClose: () => void;
  onGithub: (url: string, token: string) => void;
  onFiles: (list: FileList, zip: boolean) => void;
}

/** Import from GitHub or from the local disk. The token is not stored. */
export default function ImportDialog({ open, onClose, onGithub, onFiles }: Props) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  if (!open) return null;
  return (
    <div className="palette-backdrop" role="presentation" onClick={onClose}>
      <form
        className="palette import-dialog"
        role="dialog"
        aria-label="Import a project"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          onGithub(url, token);
        }}
      >
        <h2>Import a project</h2>
        <label>
          GitHub URL or owner/repo
          <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://github.com/octocat/Hello-World" autoFocus />
        </label>
        <label>
          Token for a private repo (kept in this tab only)
          <input type="password" value={token} autoComplete="off" onChange={(event) => setToken(event.target.value)} placeholder="optional" />
        </label>
        <p className="pane-note">
          Public repos load through the GitHub API. Limit: 200 files and about 1.5 MB, skipping node_modules, .git, dist, and .next.
          A branch or folder can be a /tree/branch/folder URL.
        </p>
        <div className="import-actions">
          <button type="submit" className="primary">Import from GitHub</button>
          <label className="file-button">
            Files
            <input
              type="file"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) onFiles(event.target.files, false);
              }}
            />
          </label>
          <label className="file-button">
            Folder
            <input
              type="file"
              hidden
              // webkitdirectory is the folder picker. The attribute is non-standard.
              {...{ webkitdirectory: "", directory: "" }}
              onChange={(event) => {
                if (event.target.files) onFiles(event.target.files, false);
              }}
            />
          </label>
          <label className="file-button">
            Zip
            <input
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={(event) => {
                if (event.target.files) onFiles(event.target.files, true);
              }}
            />
          </label>
        </div>
      </form>
    </div>
  );
}
