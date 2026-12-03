import { test } from "node:test";
import assert from "node:assert/strict";
import { botName, isAutomated } from "../bots.js";

test("flags crawlers, scripts, libraries and probes", () => {
  for (const ua of [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0)",
    "curl/8.4.0",
    "Wget/1.21.4",
    "python-requests/2.32.3",
    "Go-http-client/2.0",
    "kube-probe/1.31",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0",
    "UptimeRobot/2.0",
  ]) {
    assert.equal(isAutomated(ua), true, ua);
  }
});

test("treats a missing user agent as automated", () => {
  assert.equal(isAutomated(null), true);
  assert.equal(isAutomated("  "), true);
});

test("does not flag browsers or mobile app clients", () => {
  for (const ua of [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0",
    "okhttp/4.12.0",
    "MyShop/3.2 CFNetwork/1474 Darwin/23.0.0",
  ]) {
    assert.equal(isAutomated(ua), false, ua);
  }
});

test("botName picks the product token that marked the client as automated", () => {
  const cases: [string | null, string | null][] = [
    ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Googlebot"],
    ["Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)", "bingbot"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/120.0.0.0 Safari/537.36", "HeadlessChrome"],
    ["curl/8.4.0", "curl"],
    ["python-requests/2.32.3", "python-requests"],
    ["kube-probe/1.31", "kube-probe"],
    [null, "(no user agent)"],
    ["  ", "(no user agent)"],
    ["Mozilla/5.0 (Macintosh)", null],
    ["okhttp/4.12.0", null],
  ];
  for (const [ua, name] of cases) assert.equal(botName(ua), name, String(ua));
});

test("botName and isAutomated agree", () => {
  for (const ua of [null, "", "curl/8", "Mozilla/5.0", "UptimeRobot/2.0", "Java/17", "okhttp/4"]) {
    assert.equal(botName(ua) !== null, isAutomated(ua), String(ua));
  }
});
