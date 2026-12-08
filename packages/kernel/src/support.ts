import { checkSupport } from "unkernel";
import type { SupportReport } from "unkernel";

export type { SupportReport };

/**
 * Check whether this browser can boot the guest at all. The kernel needs
 * WebAssembly with JSPI (`WebAssembly.Suspending`); without it there is
 * no fallback, so the web app shows the problems and stops.
 */
export async function checkBrowserSupport(): Promise<SupportReport> {
  return checkSupport();
}

/** One friendly sentence per problem, for the unsupported-browser screen. */
export function supportHints(report: SupportReport): string[] {
  if (report.ok) return [];
  const hints: string[] = [];
  if (!report.wasm) hints.push("WebAssembly is unavailable or disabled in this browser.");
  if (!report.bigint) hints.push("This browser is too old (no BigInt support). Please update it.");
  // The SDK only probes JSPI when wasm and BigInt are present; blame JSPI
  // only when those prerequisites passed, or the hint misleads.
  if (!report.jspi && report.wasm && report.bigint) {
    hints.push(
      "Your browser does not support WebAssembly JSPI yet. Please use a current version of Chrome, Edge, Firefox or Safari.",
    );
  }
  if (hints.length === 0) hints.push(...report.problems);
  return hints;
}
