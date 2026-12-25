import { safeStorageGet, safeStorageSet } from "./safe-storage";

export const HTTPS_UPGRADE_SESSION_KEY = "hes_https_upgrade_attempted";

export interface LocationLike {
  protocol: string;
  hostname: string;
  host: string;
  pathname: string;
  search: string;
  hash: string;
}

export interface HttpsUpgradeDecision {
  shouldRedirect: boolean;
  targetUrl: string | null;
}

/**
 * Checks whether a hostname refers to localhost, loopback, or a private LAN IP.
 * Auto-HTTPS upgrades must never fire on these hosts.
 */
export function isPrivateOrLocalHost(hostname: string): boolean {
  const host = (hostname || "").trim().toLowerCase();
  if (!host) return true;
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    return true;
  }

  if (host.startsWith("192.168.") || host.startsWith("10.")) {
    return true;
  }

  // RFC 1918 172.16.0.0 - 172.31.255.255
  const match172 = /^172\.(\d{1,3})\./.exec(host);
  if (match172) {
    const secondOctet = Number(match172[1]);
    if (secondOctet >= 16 && secondOctet <= 31) {
      return true;
    }
  }

  return false;
}

/**
 * Pure decision helper for one-time client-side HTTP -> HTTPS upgrade.
 * Preserves host, pathname, query string, and hash fragment.
 */
export function shouldUpgradeToHttps(
  locationLike: LocationLike,
  alreadyAttempted: boolean
): HttpsUpgradeDecision {
  if (alreadyAttempted) {
    return { shouldRedirect: false, targetUrl: null };
  }

  const protocol = (locationLike.protocol || "").trim().toLowerCase();
  if (protocol !== "http:") {
    return { shouldRedirect: false, targetUrl: null };
  }

  if (isPrivateOrLocalHost(locationLike.hostname)) {
    return { shouldRedirect: false, targetUrl: null };
  }

  const host = (locationLike.host || locationLike.hostname || "").trim();
  if (!host) {
    return { shouldRedirect: false, targetUrl: null };
  }

  const pathname = locationLike.pathname || "/";
  const search = locationLike.search || "";
  const hash = locationLike.hash || "";

  return {
    shouldRedirect: true,
    targetUrl: `https://${host}${pathname}${search}${hash}`,
  };
}

/**
 * Client-only one-time HTTP -> HTTPS redirect guard.
 * Uses safeStorage so Safari Private Mode never throws or loops.
 */
export function attemptAutoHttpsUpgrade(): boolean {
  if (typeof window === "undefined" || !window.location) {
    return false;
  }

  try {
    const alreadyAttempted =
      safeStorageGet(HTTPS_UPGRADE_SESSION_KEY, "session") === "1";

    const decision = shouldUpgradeToHttps(
      {
        protocol: window.location.protocol,
        hostname: window.location.hostname,
        host: window.location.host,
        pathname: window.location.pathname,
        search: window.location.search,
        hash: window.location.hash,
      },
      alreadyAttempted
    );

    if (!decision.shouldRedirect || !decision.targetUrl) {
      return false;
    }

    safeStorageSet(HTTPS_UPGRADE_SESSION_KEY, "1", "session");
    window.location.replace(decision.targetUrl);
    return true;
  } catch {
    return false;
  }
}
