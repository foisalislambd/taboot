/** Small typed localStorage helpers. Everything stored here stays on the
 * user's device: settings and a backup copy of the project. */

const PREFIX = "taboot.";

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function saveJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the app keeps working in memory.
  }
}

export interface TabootSettings {
  /** Guest RAM in MiB; 0 = automatic (the SDK picks per device). */
  memoryMiB: number;
  distro: "alpine" | "debian";
  networkOn: boolean;
  wispUrl: string;
  persistentDisk: boolean;
}

export interface WorkspaceLayout {
  tabs: string[];
  activeFile: string | null;
  side: "explorer" | "settings" | null;
  showPreview: boolean;
  panelOpen: boolean;
  panelTab: "terminal" | "output" | "problems";
  sidebarWidth: number;
  panelHeight: number;
  activityOpen: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Last tabs, open file, and workbench layout. Null when this browser has none yet. */
export function loadWorkspace(): WorkspaceLayout | null {
  const raw = loadJSON<unknown>("workspace.v1", null);
  if (!isRecord(raw) || !Array.isArray(raw.tabs)) return null;
  const tabs = raw.tabs.filter((item): item is string => typeof item === "string" && item.length > 0);
  const panelTab = raw.panelTab === "output" || raw.panelTab === "problems" || raw.panelTab === "terminal" ? raw.panelTab : "terminal";
  const side = raw.side === "explorer" || raw.side === "settings" || raw.side === null ? raw.side : "explorer";
  return {
    tabs,
    activeFile: typeof raw.activeFile === "string" ? raw.activeFile : null,
    side,
    showPreview: raw.showPreview === true,
    panelOpen: raw.panelOpen !== false,
    panelTab,
    sidebarWidth: typeof raw.sidebarWidth === "number" && raw.sidebarWidth >= 180 && raw.sidebarWidth <= 480 ? raw.sidebarWidth : 264,
    panelHeight: typeof raw.panelHeight === "number" && raw.panelHeight >= 96 && raw.panelHeight <= 480 ? raw.panelHeight : 220,
    activityOpen: raw.activityOpen !== false,
  };
}

export const DEFAULT_SETTINGS: TabootSettings = {
  memoryMiB: 0,
  distro: "alpine",
  networkOn: false,
  wispUrl: "",
  persistentDisk: true,
};

/**
 * Load settings with per-field validation: stored JSON is user-editable
 * (devtools, older app versions), and a single corrupt field (e.g.
 * `wispUrl: 123`) must degrade to its default, never crash the boot.
 */
/** The memory sizes the settings UI offers; anything else is not a usable value. */
const MEMORY_OPTIONS: readonly number[] = [0, 512, 1024, 2048];

export function loadSettings(): TabootSettings {
  const raw = loadJSON<Partial<TabootSettings>>("settings.v1", {});
  return {
    // Only the offered sizes are accepted: a stored 37 or 1.5 (devtools
    // edit, older version) would boot with a nonsense size and render
    // as a blank select in the UI. Anything else degrades to automatic.
    memoryMiB:
      typeof raw.memoryMiB === "number" && MEMORY_OPTIONS.includes(raw.memoryMiB)
        ? raw.memoryMiB
        : DEFAULT_SETTINGS.memoryMiB,
    distro: raw.distro === "debian" ? "debian" : "alpine",
    networkOn: typeof raw.networkOn === "boolean" ? raw.networkOn : DEFAULT_SETTINGS.networkOn,
    wispUrl: typeof raw.wispUrl === "string" ? raw.wispUrl : DEFAULT_SETTINGS.wispUrl,
    persistentDisk:
      typeof raw.persistentDisk === "boolean" ? raw.persistentDisk : DEFAULT_SETTINGS.persistentDisk,
  };
}
