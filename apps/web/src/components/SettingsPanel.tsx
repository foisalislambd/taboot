import { useEffect, useState } from "react";
import { defaultWispUrl } from "../config";
import type { TabootSettings } from "../lib/storage";

interface Props {
  settings: TabootSettings;
  onReboot: (next: TabootSettings, restore?: Uint8Array) => void;
  onSaveSnapshot: () => void;
  onResetDisk: () => void;
}

export default function SettingsPanel({ settings, onReboot, onSaveSnapshot, onResetDisk }: Props) {
  const [draft, setDraft] = useState<TabootSettings>(settings);
  const [restoreNote, setRestoreNote] = useState("");
  const [dirtyNote, setDirtyNote] = useState("");

  // The panel stays mounted across tab switches now, so re-sync the
  // draft whenever the committed settings change underneath it (an
  // Apply, a boot with stored settings).
  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const set = <K extends keyof TabootSettings>(key: K, value: TabootSettings[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  // Saving a snapshot or resetting the disk reboots with the COMMITTED
  // settings; un-applied draft edits would be silently discarded by
  // that reboot. Guard both actions instead of losing the edits.
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const guardDirty = (action: () => void) => () => {
    if (dirty) {
      setDirtyNote("You have un-applied settings changes. Apply & reboot, or discard them, first.");
      return;
    }
    setDirtyNote("");
    action();
  };

  const MAX_SNAPSHOT_BYTES = 512 * 1024 * 1024;
  const onRestoreFile = async (file: File | undefined, input: HTMLInputElement) => {
    // Reset the input so choosing the same file again fires onChange.
    input.value = "";
    if (!file) return;
    if (file.size > MAX_SNAPSHOT_BYTES) {
      setRestoreNote(`${file.name} is too large to be a Taboot snapshot (limit 512 MiB).`);
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      setRestoreNote(`Restoring ${file.name} — the guest reboots from the snapshot.`);
      onReboot(draft, bytes);
    } catch (restoreError) {
      setRestoreNote(
        `Could not read ${file.name}: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
      );
    }
  };

  return (
    <div className="settings">
      <div className="pane-head">
        <span>Guest settings</span>
      </div>
      <label>
        Linux distribution
        <select value={draft.distro} onChange={(e) => set("distro", e.target.value as TabootSettings["distro"])}>
          <option value="alpine">Alpine (small, fast)</option>
          <option value="debian">Debian 13 (bigger, needs the Debian image hosted)</option>
        </select>
      </label>
      <label>
        Guest memory
        <select value={draft.memoryMiB} onChange={(e) => set("memoryMiB", Number(e.target.value))}>
          <option value={0}>Automatic (recommended)</option>
          <option value={512}>512 MiB</option>
          <option value={1024}>1 GiB</option>
          <option value={2048}>2 GiB</option>
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={draft.persistentDisk}
          onChange={(e) => set("persistentDisk", e.target.checked)}
        />
        Persistent guest disk (changes survive reloads)
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={draft.networkOn}
          onChange={(e) => set("networkOn", e.target.checked)}
        />
        Guest internet through a Wisp proxy (package installs need this)
      </label>
      <label>
        Wisp endpoint
        <input
          type="text"
          value={draft.wispUrl}
          onChange={(e) => set("wispUrl", e.target.value)}
          placeholder={defaultWispUrl() || "wss://your-wisp-host/"}
        />
      </label>
      <p className="pane-note">
        Guest traffic is limited to package registries and common dev hosts by Taboot's allowlist.
        Turning networking on boots the guest without the worker so the allowlist can be enforced.
      </p>
      <div className="settings-actions">
        <button type="button" className="primary" onClick={() => onReboot(draft)}>
          Apply &amp; reboot guest
        </button>
        {dirty && (
          <button type="button" onClick={() => setDraft(settings)}>
            Discard changes
          </button>
        )}
      </div>
      {dirtyNote && <p className="pane-note">{dirtyNote}</p>}

      <div className="pane-head">
        <span>Snapshot</span>
      </div>
      <p className="pane-note">
        A snapshot freezes the whole machine (memory + state) to a file. Restoring needs the same
        distro and an unchanged guest disk, or the boot will refuse and start fresh instead.
        Saving a snapshot stops the current guest; Taboot reboots it afterwards.
      </p>
      <div className="settings-actions">
        <button type="button" onClick={guardDirty(onSaveSnapshot)}>
          Save snapshot…
        </button>
        <label className="file-button">
          Restore from file…
          <input
            type="file"
            accept=".bin,.snap,application/octet-stream"
            hidden
            onChange={(e) => void onRestoreFile(e.target.files?.[0], e.target)}
          />
        </label>
      </div>
      {restoreNote && <p className="pane-note">{restoreNote}</p>}

      <div className="pane-head">
        <span>Danger zone</span>
      </div>
      <div className="settings-actions">
        <button
          type="button"
          className="danger"
          onClick={guardDirty(() => {
            if (window.confirm("Delete the persistent guest disk? The guest starts fresh next boot. Project files are kept.")) {
              onResetDisk();
            }
          })}
        >
          Reset guest disk
        </button>
      </div>
    </div>
  );
}
