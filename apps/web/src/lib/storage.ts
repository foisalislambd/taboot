/** Small typed localStorage helpers. Everything stored here stays on the
 * user's device: settings, the AI key, and a backup copy of the project. */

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

export function loadString(key: string, fallback = ""): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveString(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(PREFIX + key, value);
    else localStorage.removeItem(PREFIX + key);
  } catch {
    // ignore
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

export const DEFAULT_SETTINGS: TabootSettings = {
  memoryMiB: 0,
  distro: "alpine",
  networkOn: false,
  wispUrl: "",
  persistentDisk: true,
};

export function loadSettings(): TabootSettings {
  return { ...DEFAULT_SETTINGS, ...loadJSON<Partial<TabootSettings>>("settings.v1", {}) };
}
