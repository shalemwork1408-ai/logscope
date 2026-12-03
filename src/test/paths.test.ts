import { test } from "node:test";
import assert from "node:assert/strict";
import { templatePath, truncatePath } from "../paths.js";

test("replaces numeric segments with :id", () => {
  assert.equal(templatePath("/api/orders/9917"), "/api/orders/:id");
  assert.equal(templatePath("/api/products/7/reviews"), "/api/products/:id/reviews");
  assert.equal(templatePath("/a/1/b/2"), "/a/:id/b/:id");
});

test("replaces UUIDs and long hex ids", () => {
  assert.equal(
    templatePath("/users/3F2B8C1E-9D4A-4B6E-8F1A-2C3D4E5F6A7B/avatar"),
    "/users/:uuid/avatar",
  );
  assert.equal(templatePath("/blobs/5f1d7a9c2b3e4f60a1b2c3d4"), "/blobs/:hash");
});

test("leaves ordinary segments alone", () => {
  for (const path of ["/", "/v2/items", "/page-2", "/static/app.js", "/cafe", "/abc123", "-"]) {
    assert.equal(templatePath(path), path);
  }
});

test("keeps a trailing slash", () => {
  assert.equal(templatePath("/api/orders/12/"), "/api/orders/:id/");
});

test("truncatePath keeps the first n segments", () => {
  assert.equal(truncatePath("/api/products/42/reviews", 2), "/api/products");
  assert.equal(truncatePath("/api/products/42/reviews", 1), "/api");
  assert.equal(truncatePath("/api/products", 2), "/api/products");
  assert.equal(truncatePath("/api/products/", 2), "/api/products");
  assert.equal(truncatePath("/", 1), "/");
  assert.equal(truncatePath("-", 1), "-");
});
