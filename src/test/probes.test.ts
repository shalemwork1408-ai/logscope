import { test } from "node:test";
import assert from "node:assert/strict";
import { isProbe } from "../probes.js";

test("flags paths that scanners commonly probe", () => {
  for (const path of [
    "/.env",
    "/.env.production",
    "/app/.git/config",
    "/.git",
    "/.aws/credentials",
    "/.DS_Store",
    "/wp-login.php",
    "/blog/wp-admin/setup-config.php",
    "/xmlrpc.php",
    "/phpmyadmin/index.php",
    "/pma/",
    "/server-status",
    "/actuator/env",
    "/cgi-bin/luci",
    "/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php",
    "/boaform/admin/formLogin",
    "/HNAP1",
    "/backup.sql",
    "/index.php.bak",
    "/static/../../etc/passwd",
    "/static/%2e%2e%2fetc/passwd",
    "/files/..\\..\\windows\\win.ini",
  ]) {
    assert.equal(isProbe(path), true, path);
  }
});

test("leaves ordinary application paths alone", () => {
  for (const path of [
    "/",
    "/admin",
    "/login",
    "/api/products/42",
    "/static/app.css",
    "/environment",
    "/docs/git-guide",
    "/blog/wordpress-tips",
    "/actuators-list",
    "/.well-known/acme-challenge/abc",
    "/sql/intro",
    "/files/report.old.pdf",
    "-",
  ]) {
    assert.equal(isProbe(path), false, path);
  }
});
