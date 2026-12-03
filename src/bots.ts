/**
 * Heuristic detection of automated traffic: search engine crawlers, scripts
 * and HTTP libraries, uptime monitors and orchestrator health probes.
 *
 * This is deliberately simple substring matching. It catches clients that
 * identify themselves honestly; it is not a defence against bots that spoof
 * a browser user agent.
 */
// Plain substrings, matched case-insensitively. HTTP client libraries used by
// real mobile apps (e.g. okhttp, CFNetwork) are intentionally not listed.
const MARKERS = [
  "bot", "crawl", "spider", "slurp", "scrapy", "headless", "phantomjs",
  "curl/", "wget/", "python-", "aiohttp", "httpx", "go-http-client", "java/",
  "libwww", "axios/", "node-fetch", "kube-probe", "healthcheck", "uptime",
  "pingdom", "monitor",
];

const AUTOMATED = new RegExp(MARKERS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");

/**
 * True when the user agent looks automated. A missing user agent counts as
 * automated too, since every mainstream browser sends one.
 */
export function isAutomated(userAgent: string | null): boolean {
  if (userAgent === null || userAgent.trim() === "") return true;
  return AUTOMATED.test(userAgent);
}

/**
 * A short name for an automated client, taken from the user agent token that
 * gave it away: "Googlebot", "python-requests", "kube-probe". Returns
 * "(no user agent)" when there was none, and null for clients that do not
 * look automated.
 */
export function botName(userAgent: string | null): string | null {
  if (userAgent === null || userAgent.trim() === "") return "(no user agent)";
  if (!AUTOMATED.test(userAgent)) return null;
  // Product tokens look like "Name/1.2"; skip URLs such as "+http://www.google.com/bot.html".
  const tokens = userAgent.split(/[\s;()]+/).filter((t) => t !== "" && !t.includes("://") && !t.startsWith("+"));
  const match = tokens.find((t) => AUTOMATED.test(t + "/"));
  const token = match ?? tokens[0] ?? userAgent;
  return token.split("/")[0] || token;
}
