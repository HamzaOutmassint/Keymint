export type UserAgentSummary = {
  browser: "Edge" | "Firefox" | "Chrome" | "Safari" | "Unknown";
  os: "Windows" | "macOS" | "Android" | "iOS" | "Linux" | "Unknown";
  device: "Mobile" | "Desktop";
};

/**
 * A coarse description of a user agent, for the activity log and the
 * signed-in device list. Order matters: Edge and Chrome both claim "Chrome/",
 * Android user agents also contain "Linux", and iOS ones "Mac OS".
 */
export function describeUserAgent(userAgent: string | null | undefined): UserAgentSummary {
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Unknown";
  // iPhone and iPad user agents say "like Mac OS X", so check them first.
  const os = /Windows/.test(ua)
    ? "Windows"
    : /iPhone|iPad/.test(ua)
      ? "iOS"
      : /Mac OS/.test(ua)
        ? "macOS"
        : /Android/.test(ua)
          ? "Android"
          : /Linux/.test(ua)
            ? "Linux"
            : "Unknown";
  const device = /Mobile|Android|iPhone/.test(ua) ? "Mobile" : "Desktop";
  return { browser, os, device };
}

/** "Firefox on Linux", "Browser on Android", or "Unknown device". */
export function deviceLabel(userAgent: string | null | undefined) {
  const { browser, os } = describeUserAgent(userAgent);
  if (browser === "Unknown" && os === "Unknown") return "Unknown device";
  return `${browser === "Unknown" ? "Browser" : browser} on ${os === "Unknown" ? "an unknown system" : os}`;
}
