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
