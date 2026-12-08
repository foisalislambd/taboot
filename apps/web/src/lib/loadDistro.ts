import {
  DISTRO_BUFFER_MAX_BYTES,
  DISTRO_BUFFER_MIN_BYTES,
  distroCandidates,
  distroProbePlan,
  distroProbeRejectDetail,
  formatDistroLoadError,
  type DistroAttempt,
  type DistroId,
} from "./distroSource";

function contentLengthOf(response: Response): number | null {
  const raw = response.headers.get("content-length");
  if (raw == null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function fetchFailureDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "Failed to fetch") {
    return "Failed to fetch (the browser blocked the response, usually because it is cross-origin and sends no Access-Control-Allow-Origin)";
  }
  return message;
}

async function bufferBody(response: Response): Promise<Uint8Array | string> {
  const reader = response.body?.getReader();
  if (!reader) return "empty response body";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > DISTRO_BUFFER_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return `response ignored Range and grew past ${DISTRO_BUFFER_MAX_BYTES} bytes`;
    }
    chunks.push(value);
  }
  if (total < DISTRO_BUFFER_MIN_BYTES) return `downloaded ${total} bytes, not a guest image`;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * A URL the kernel can range-read: a same-origin (or other CORS + Range)
 * image, or a blob URL created from a small full-body download.
 */
export async function resolveDistroUrl(distro: DistroId): Promise<string> {
  const base = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
  const configured = distro === "debian" ? import.meta.env.VITE_DEBIAN_URL : import.meta.env.VITE_DISTRO_URL;
  const { candidates, skipped } = distroCandidates({
    distro,
    base,
    configured: configured || undefined,
  });
  const attempts: DistroAttempt[] = [...skipped];
  for (const url of candidates) {
    try {
      const response = await fetch(url, {
        headers: { Range: "bytes=0-0" },
        cache: "no-store",
      });
      const length = contentLengthOf(response);
      const plan = distroProbePlan(response.status, length);
      if (plan === "range") {
        await response.body?.cancel().catch(() => undefined);
        return url;
      }
      if (plan === "buffer") {
        const body = await bufferBody(response);
        if (typeof body === "string") {
          attempts.push({ url, detail: `HTTP ${response.status}: ${body}` });
          continue;
        }
        const copy = new ArrayBuffer(body.byteLength);
        new Uint8Array(copy).set(body);
        const blob = new Blob([copy], { type: "application/octet-stream" });
        return URL.createObjectURL(blob);
      }
      await response.body?.cancel().catch(() => undefined);
      attempts.push({ url, detail: distroProbeRejectDetail(response.status, length) });
    } catch (error) {
      attempts.push({ url, detail: fetchFailureDetail(error) });
    }
  }
  throw new Error(formatDistroLoadError(distro, attempts));
}
