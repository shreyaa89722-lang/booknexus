/**
 * Regression Tests for Browser E2E Fixes & Part B Fixes (B1-B7)
 * Runs strictly offline / in-memory without touching Atlas or .env.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");
const vm = require("vm");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
  module.paths.push(backendNodeModules);
}
const express = require("express");
const { createStaticOptions } = require("../backend/config/staticOptions");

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
    /www\.googleapis\.com\/books\/v1\/volumes/.test(indexHtml) && /openlibrary\.org\/search\.json/.test(indexHtml),
    "index.html keeps real Google Books and OpenLibrary cover lookup features"
  );
  assert(
    !indexHtml.includes("initSeededLocalCovers"),
    "index.html does not overwrite working seeded covers with initSeededLocalCovers"
  );
  assert(
    !indexHtml.includes('rel="preload" as="image" href="https://covers.openlibrary.org/b/isbn/9780073398204-L.jpg') &&
      !indexHtml.includes('rel="preload" as="image" href="https://covers.openlibrary.org/b/isbn/9780073398273-L.jpg'),
    "index.html omits only the two genuinely 404 OpenLibrary preload URLs (9780073398204, 9780073398273)"
  );
  assert(
    indexHtml.includes('loading="lazy" decoding="async"'),
    "index.html adds loading=\"lazy\" decoding=\"async\" on cover images"
  );

  const serverSrc = fs.readFileSync(path.resolve(__dirname, "../backend/server.js"), "utf8");
  assert(
    serverSrc.includes('"https://www.googleapis.com"') && serverSrc.includes('"https://openlibrary.org"'),
    "backend/server.js CSP connectSrc allows https://www.googleapis.com and https://openlibrary.org"
  );

  // --- Attempt 2 Scenario 1 Fixes: Grid pagination + guest notification suppression ---
  assert(
    indexHtml.includes("let cxVisibleLimit = 36;") && indexHtml.includes("window.cxShowMore"),
    "index.html paginates renderBookGrid (36 per batch) so catalog renders fast without DOM overload"
  );

  const bridgeSrc = fs.readFileSync(path.resolve(__dirname, "../frontend/js/bridge.js"), "utf8");
  let capturedFetchUrls = [];
  const noop2 = () => {};
  const fakeEl2 = {
    value: "", textContent: "", hidden: true, style: {},
    classList: { add: noop2, remove: noop2, contains: () => false, toggle: noop2 },
    setAttribute: noop2, getAttribute: () => null, removeAttribute: noop2,
    addEventListener: noop2, querySelector: () => null, querySelectorAll: () => [],
    closest: () => null, appendChild: noop2, insertBefore: noop2, insertAdjacentHTML: noop2,
  };
  let scheduledFns = [];
  const guestWin = {
    document: {
      readyState: "complete", body: { ...fakeEl2 }, head: { ...fakeEl2 }, documentElement: { ...fakeEl2 },
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ ...fakeEl2 }), addEventListener: noop2,
    },
    location: { protocol: "http:", hostname: "localhost", port: "5055", origin: "http://localhost:5055", pathname: "/", search: "", hash: "" },
    localStorage: { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; }, clear() { this._s = {}; } },
    sessionStorage: { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; }, clear() { this._s = {}; } },
    navigator: {}, history: { replaceState: noop2 },
    currentUser: { name: "H M Nanditha", email: "nanditha@univ.edu" },
    fetch: async (url) => { capturedFetchUrls.push(String(url)); return { ok: true, json: async () => ({ success: true, data: [] }) }; },
    setTimeout: (fn) => { scheduledFns.push(fn); return scheduledFns.length; },
    clearTimeout: noop2, setInterval: () => 0, clearInterval: noop2, addEventListener: noop2,
    console: { log: noop2, warn: noop2, error: noop2 },
  };
  guestWin.window = guestWin;
  vm.runInContext(bridgeSrc, vm.createContext(guestWin));
  for (const fn of scheduledFns) { if (typeof fn === "function") await fn(); }
  assert(
    !capturedFetchUrls.some((u) => u.includes("/notifications")),
    "bridge.js does not call /api/notifications in guest mode without an auth token"
  );

  const httpReq = (port, p, headers = {}) => new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: p, headers: { Connection: "close", ...headers } }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on("error", reject);
  });

  // --- Step 0.3: Static Cache-Control + ETag Revalidation + vercel.json ---
  const staticApp = express();
  staticApp.use(express.static(path.resolve(__dirname, "../frontend"), createStaticOptions()));
  const staticSrv = await new Promise((resolve) => {
    const s = http.createServer(staticApp).listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = staticSrv.address();
    for (const file of ["/index.html", "/js/bridge.js", "/js/authRequests.js"]) {
      const r = await httpReq(port, file);
      const cc = r.headers["cache-control"] || "";
      const etag = r.headers["etag"] || "";
      assert(r.status === 200 && cc === "no-cache" && !cc.includes("immutable") && Boolean(etag),
        `HTTP ${file}: Cache-Control is 'no-cache' with ETag (${etag.slice(0, 14)}...)`);
    }
    const r1 = await httpReq(port, "/js/bridge.js");
    const etag = r1.headers["etag"];
    const r304 = await httpReq(port, "/js/bridge.js", { "If-None-Match": etag });
    assert(r304.status === 304, "HTTP /js/bridge.js ETag If-None-Match returns 304 Not Modified");
  } finally {
    await new Promise((resolve) => staticSrv.close(resolve));
  }

  const fakeRes = { _h: {}, setHeader(k, v) { this._h[k.toLowerCase()] = v; } };
  createStaticOptions().setHeaders(fakeRes, "/app/frontend/dist/assets/index-DeadBeef.js");
  assert(
    fakeRes._h["cache-control"] === "public, max-age=31536000, immutable",
    "staticOptions sets immutable ONLY for hashed frontend/dist/assets/* bundles"
  );

  for (const vjPath of ["../vercel.json", "../frontend/vercel.json"]) {
    const vj = JSON.parse(fs.readFileSync(path.resolve(__dirname, vjPath), "utf8"));
    const jsCssRule = (vj.headers || []).find((h) => h.source === "/(js|css)/(.*)");
    const assetRule = (vj.headers || []).find((h) => h.source === "/assets/(.*)");
    const jsCssVal = jsCssRule?.headers?.find((h) => h.key === "Cache-Control")?.value;
    const assetVal = assetRule?.headers?.find((h) => h.key === "Cache-Control")?.value;
    assert(jsCssVal === "no-cache" && assetVal === "public, max-age=31536000, immutable",
      `${vjPath} serves /(js|css)/(.*) as no-cache and /assets/(.*) as immutable`);
  }

  // --- Step 0.4: No hardcoded demo identity / credential seeding in frontend ---
  assert(
    !indexHtml.includes("nanditha@univ.edu") && !indexHtml.includes("rahul@univ.edu") && !indexHtml.includes("sarah@univ.edu"),
    "index.html has no hardcoded demo student emails"
  );
  assert(
    !indexHtml.includes("booknexus.student@gmail.com") && !indexHtml.includes("booknexus.admin@gmail.com") && !indexHtml.includes("booknexus.librarian@gmail.com"),
    "index.html has no hardcoded staff/student credentials in DEMO_SEED or NX_STAFF"
  );
  assert(
    !bridgeSrc.includes("scholar@univ.edu") && !bridgeSrc.includes("'student123'") && !bridgeSrc.includes("booknexus.library@okhdfcbank") && !bridgeSrc.includes("nandithahm123@gmail.com"),
    "bridge.js has no hardcoded demo student roster, password fallbacks, or demo UPI/email defaults"
  );
  assert(
    !bridgeSrc.includes("localStorage.setItem(KEY, JSON.stringify(d))"),
    "bridge.js hookAuth does not seed localStorage demo credentials"
  );

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exit(1);
});
