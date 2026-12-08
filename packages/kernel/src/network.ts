import { policyBackend, wispBackend } from "unkernel";
import type { NetBackend, NetPolicyInfo } from "unkernel";

/**
 * Guest networking. The guest has no raw sockets in a browser; its traffic
 * goes through a Wisp proxy. An optional allowlist (enforced with the
 * SDK's `policyBackend`) restricts which hosts the guest may reach — by
 * default Taboot allows only package registries and common dev hosts.
 *
 * Known limit: the check is name-based (SNI/Host/DNS name). A guest using
 * Encrypted Client Hello could hide a different inner origin behind an
 * allowed outer name; the allowlist is a strong default guardrail, not a
 * proof that no other host can ever be reached.
 */

/** Hosts allowed by default: package registries and source hosts. */
export const DEFAULT_ALLOWLIST: readonly string[] = [
  "dl-cdn.alpinelinux.org",
  "*.alpinelinux.org",
  "deb.debian.org",
  "*.debian.org",
  "archive.ubuntu.com",
  "*.ubuntu.com",
  "registry.npmjs.org",
  "*.npmjs.org",
  "nodejs.org",
  "*.nodejs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "*.pythonhosted.org",
  "crates.io",
  "*.crates.io",
  "static.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "*.golang.org",
  "github.com",
  "*.github.com",
  "githubusercontent.com",
  "*.githubusercontent.com",
  "objects.githubusercontent.com",
];

/**
 * Does `host` match the allowlist? A pattern is either an exact host
 * (`pypi.org`) or a suffix wildcard (`*.debian.org`, which also matches
 * the bare domain). Matching is case-insensitive. Pure and tested.
 */
export function isAllowedHost(host: string, allowlist: readonly string[]): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (!h) return false;
  for (const raw of allowlist) {
    const pattern = raw.trim().toLowerCase();
    if (!pattern) continue;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(2);
      if (h === suffix || h.endsWith("." + suffix)) return true;
    } else if (h === pattern) {
      return true;
    }
  }
  return false;
}

/** The host name a policy check should use for one guest connection. */
export function policyHost(info: NetPolicyInfo): string | undefined {
  return info.name ?? info.dnsName ?? undefined;
}

/**
 * Build the network backend for a boot. With an allowlist, connections
 * whose sniffed SNI/Host (or DNS name) is not allowed are refused; with
 * no allowlist (empty array), the Wisp backend is used directly.
 */
export function buildWispBackend(servers: string | readonly string[], allowlist: readonly string[]): NetBackend {
  const inner = wispBackend(typeof servers === "string" ? servers : [...servers]);
  if (allowlist.length === 0) return inner;
  return policyBackend(inner, (info) => {
    const host = policyHost(info);
    // Without a name we cannot check the destination; refuse rather than
    // leak the connection to an unchecked address.
    if (!host) return false;
    return isAllowedHost(host, allowlist);
  }, { connectByName: true });
}
