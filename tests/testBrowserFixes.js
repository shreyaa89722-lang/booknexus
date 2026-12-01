/**
 * Regression Tests for Browser E2E Fixes & Part B Fixes (B1-B7)
 * Runs strictly offline / in-memory without touching Atlas or .env.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ ${message}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${message}`);
    failed++;
  }
}

function testBridgeApiBase(locationProps) {
  const src = fs.readFileSync(path.resolve(__dirname, "../frontend/js/bridge.js"), "utf8");
  const noop = () => {};
  const fakeEl = {
    value: "",
    textContent: "",
    hidden: true,
    style: {},
    classList: { add: noop, remove: noop, contains: () => false, toggle: noop },
    setAttribute: noop,
    getAttribute: () => null,
    removeAttribute: noop,
    addEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    appendChild: noop,
    insertBefore: noop,
    insertAdjacentHTML: noop,
  };
  const doc = {
    readyState: "complete",
    body: { ...fakeEl },
    head: { ...fakeEl },
    documentElement: { ...fakeEl },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ ...fakeEl }),
    addEventListener: noop,
  };
  const win = {
    document: doc,
    location: { protocol: "http:", hostname: "localhost", port: "5055", origin: "http://localhost:5055", pathname: "/", search: "", hash: "", ...locationProps },
    localStorage: { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; }, clear() { this._s = {}; } },
    sessionStorage: { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; }, clear() { this._s = {}; } },
    navigator: {},
    history: { replaceState: noop },
    fetch: async () => ({ ok: true, json: async () => ({ success: true, data: [] }) }),
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    addEventListener: noop,
    console: { log: noop, warn: noop, error: noop },
  };
  win.window = win;
  vm.runInContext(src, vm.createContext(win));
  return win.API_BASE;
}

async function main() {
  console.log("\n====================================================");
  console.log("BROWSER FIXES REGRESSION SUITE");
  console.log("====================================================\n");

  // --- Scenario 1 Fixes: Same-origin API_BASE + zero CSP-violating external cover fetches ---
  assert(
    testBridgeApiBase({ protocol: "http:", hostname: "localhost", port: "5055", origin: "http://localhost:5055" }) === "/api",
    "bridge.js resolves API_BASE to '/api' on http://localhost:5055"
  );
  assert(
    testBridgeApiBase({ protocol: "http:", hostname: "127.0.0.1", port: "5055", origin: "http://127.0.0.1:5055" }) === "/api",
    "bridge.js resolves API_BASE to '/api' on http://127.0.0.1:5055"
  );
  assert(
    testBridgeApiBase({ protocol: "http:", hostname: "localhost", port: "5000", origin: "http://localhost:5000" }) === "/api",
    "bridge.js resolves API_BASE to '/api' on http://localhost:5000"
  );
  assert(
    testBridgeApiBase({ protocol: "http:", hostname: "localhost", port: "5500", origin: "http://localhost:5500" }) === "http://localhost:5000/api",
    "bridge.js falls back to 'http://localhost:5000/api' on static Live Server port 5500"
  );
  assert(
    testBridgeApiBase({ protocol: "file:", hostname: "", port: "", origin: "null" }) === "http://localhost:5000/api",
    "bridge.js falls back to 'http://localhost:5000/api' under file://"
  );

  const indexHtml = fs.readFileSync(path.resolve(__dirname, "../frontend/index.html"), "utf8");
  assert(
    !/www\.googleapis\.com\/books\/v1\/volumes/.test(indexHtml),
    "index.html makes no CSP-violating fetch calls to www.googleapis.com/books/v1/volumes"
  );
  assert(
    !/openlibrary\.org\/search\.json/.test(indexHtml),
    "index.html makes no CSP-violating fetch calls to openlibrary.org/search.json"
  );
  assert(
    !/<link\s+rel=["']preload["'][^>]*covers\.openlibrary\.org/i.test(indexHtml),
    "index.html has no eager <link rel=\"preload\"> tags for covers.openlibrary.org"
  );
  assert(
    !indexHtml.includes("9780073398204-L.jpg") && !indexHtml.includes("9780073398273-L.jpg"),
    "index.html removed broken 404 OpenLibrary ISBN cover URLs (9780073398204 / 9780073398273)"
  );

  const serverSrc = fs.readFileSync(path.resolve(__dirname, "../backend/server.js"), "utf8");
  assert(
    serverSrc.includes('connectSrc: ["\'self\'", "https://accounts.google.com"]'),
    "backend/server.js keeps connect-src strict without third-party book APIs"
  );

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exit(1);
});
