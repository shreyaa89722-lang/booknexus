/**
 * Regression Tests for Browser E2E Fixes & Part B Fixes (B1-B7)
 * Runs strictly offline / in-memory without touching Atlas or .env.
 */
"use strict";
process.env.RESEND_API_KEY = "";
process.env.RESEND_TEST_RECIPIENT = "";
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "browser-fixes-test-secret-at-least-32-chars";

const fs = require("fs");
const path = require("path");
const http = require("http");
const vm = require("vm");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
  module.paths.push(backendNodeModules);
}
require("../backend/config/linuxCaseResolver");
const express = require("express");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { createStaticOptions } = require("../backend/config/staticOptions");
const { notFound, errorHandler } = require("../backend/middleware/errorMiddleware");
const generateToken = require("../backend/utils/generateToken");
const { generateOnboardingToken } = generateToken;
const { signGoogleOnboardingToken } = require("../backend/utils/onboardingToken");
const User = require("../backend/models/user");
const CollegeStudent = require("../backend/models/collegeStudent");
const Book = require("../backend/models/book");
const Rental = require("../backend/models/rental");
const Transaction = require("../backend/models/transaction");
const Notification = require("../backend/models/notification");
const emailService = require("../backend/services/emailService");
const authRoutes = require("../backend/routes/authroutes");
const bookRoutes = require("../backend/routes/bookroutes");
const notificationRoutes = require("../backend/routes/notificationRoutes");
const rentalRoutes = require("../backend/routes/rentalroutes");
const paymentRoutes = require("../backend/routes/paymentRoutes");
const analyticsRoutes = require("../backend/routes/analyticsRoutes");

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

  // --- Step 0.5: Cross-user isolation across notifications, rentals, payments, analytics ---
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 30000 } });
  await mongoose.connect(mongo.getUri());
  const apiApp = express();
  apiApp.use(express.json());
  apiApp.use("/api/auth", authRoutes);
  apiApp.use("/api/books", bookRoutes);
  apiApp.use("/api/notifications", notificationRoutes);
  apiApp.use("/api/rentals", rentalRoutes);
  apiApp.use("/api/payments", paymentRoutes);
  apiApp.use("/api/analytics", analyticsRoutes);
  apiApp.use(notFound);
  apiApp.use(errorHandler);
  const apiSrv = await new Promise((resolve) => {
    const s = http.createServer(apiApp).listen(0, "127.0.0.1", () => resolve(s));
  });

  const apiReq = (port, method, urlPath, token, body) => new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request({
      host: "127.0.0.1",
      port,
      method,
      path: urlPath,
      headers: {
        Connection: "close",
        ...(payload !== null ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });

  try {
    const { port } = apiSrv.address();
    const [studentA, studentB, studentC, libStaff] = await User.create([
      { name: "Student Alpha", email: "alpha@college.edu", usn: "CS2026-101", role: "student", password: "Password@123", registrationCompleted: true, quizCompleted: true },
      { name: "Student Beta", email: "beta@college.edu", usn: "CS2026-102", role: "student", password: "Password@123", registrationCompleted: true, quizCompleted: true },
      { name: "Student Gamma", email: "gamma@college.edu", usn: "CS2026-103", role: "student", password: "Password@123", registrationCompleted: true, quizCompleted: true },
      { name: "Staff Lib", email: "libstaff@college.edu", staffId: "LIB-901", role: "librarian", password: "Password@123", registrationCompleted: true },
    ]);
    const tokenA = generateToken(studentA);
    const tokenB = generateToken(studentB);
    const tokenLib = generateToken(libStaff);

    const bookB = await Book.create({
      title: "Beta Book",
      author: "Author B",
      subject: "Computer Science",
      genre: "Computer Science",
      owner: studentC._id,
      listingType: "p2p",
      rentalPricePerWeek: 40,
      securityDeposit: 120,
      availability: "rented",
    });
    const rentalB = await Rental.create({
      book: bookB._id,
      renter: studentB._id,
      owner: studentC._id,
      dueDate: new Date(Date.now() + 7 * 86400000),
      status: "received",
    });
    await Transaction.create({
      user: studentB._id,
      rental: rentalB._id,
      book: bookB._id,
      type: "deposit_held",
      amount: 120,
      status: "successful",
      transactionRef: "TXN-ISOLATION-1",
    });
    const [notifA, notifB] = await Notification.create([
      { user: studentA._id, userEmail: studentA.email, type: "sign_in", title: "Alpha Alert", subject: "Sign-in notice", message: "Alpha secret" },
      { user: studentB._id, userEmail: studentB.email, type: "sign_in", title: "Beta Alert", subject: "Sign-in notice", message: "Beta secret" },
    ]);
    emailService.recentNotifications.push({
      _id: "mem-b-1",
      user: studentB._id,
      userEmail: studentB.email,
      title: "Beta Mem Alert",
    });

    const getAsAWithBQuery = await apiReq(port, "GET", `/api/notifications?email=${encodeURIComponent(studentB.email)}&userId=${studentB._id}`, tokenA);
    assert(
      getAsAWithBQuery.status === 200 &&
        getAsAWithBQuery.json?.data?.length === 1 &&
        String(getAsAWithBQuery.json.data[0]._id) === String(notifA._id),
      "GET /api/notifications ignores ?email/?userId and returns strictly req.user notifications"
    );

    const getAsLib = await apiReq(port, "GET", `/api/notifications?email=${encodeURIComponent(studentB.email)}`, tokenLib);
    assert(
      getAsLib.status === 200 && getAsLib.json?.data?.length === 0,
      "GET /api/notifications as librarian does not dump other users' notifications"
    );

    const markBAsA = await apiReq(port, "PUT", `/api/notifications/${notifB._id}/read`, tokenA);
    const notifBCheck = await Notification.findById(notifB._id);
    assert(
      markBAsA.status === 403 && notifBCheck && notifBCheck.isRead === false,
      "PUT /api/notifications/:id/read blocks Student A from marking Student B's notification (403)"
    );

    const delAsAWithBEmail = await apiReq(port, "DELETE", `/api/notifications?email=${encodeURIComponent(studentB.email)}`, tokenA);
    const notifBAfterDel = await Notification.findById(notifB._id);
    const notifAAfterDel = await Notification.findById(notifA._id);
    const bMemStillThere = emailService.recentNotifications.some((n) => n._id === "mem-b-1");
    assert(
      delAsAWithBEmail.status === 200 && !notifAAfterDel && Boolean(notifBAfterDel) && bMemStillThere,
      "DELETE /api/notifications ignores ?email and clears only req.user DB + in-memory notifications"
    );

    const rentalsAsA = await apiReq(port, "GET", `/api/rentals?userId=${studentB._id}&email=${encodeURIComponent(studentB.email)}`, tokenA);
    const rentalsAsB = await apiReq(port, "GET", "/api/rentals", tokenB);
    const rentalBAsA = await apiReq(port, "GET", `/api/rentals/${rentalB._id}`, tokenA);
    assert(
      rentalsAsA.status === 200 && rentalsAsA.json?.data?.length === 0 && rentalsAsB.json?.data?.length === 1 && rentalBAsA.status === 403,
      "GET /api/rentals and /:id enforce strict req.user scoping (B sees 1, A sees 0 & gets 403 on B's id)"
    );

    const txAsA = await apiReq(port, "GET", `/api/payments?userId=${studentB._id}&email=${encodeURIComponent(studentB.email)}`, tokenA);
    const txAsB = await apiReq(port, "GET", "/api/payments", tokenB);
    assert(
      txAsA.status === 200 && txAsA.json?.data?.length === 0 && txAsB.json?.data?.length === 1,
      "GET /api/payments ignores ?userId/?email and scopes strictly to req.user"
    );

    const dashAsA = await apiReq(port, "GET", `/api/analytics/user-dashboard?userId=${studentB._id}&email=${encodeURIComponent(studentB.email)}`, tokenA);
    const dashAsB = await apiReq(port, "GET", "/api/analytics/user-dashboard", tokenB);
    const overviewAsA = await apiReq(port, "GET", "/api/analytics/overview", tokenA);
    assert(
      dashAsA.status === 200 &&
        dashAsA.json?.data?.rentals?.borrowed?.length === 0 &&
        dashAsA.json?.data?.transactions?.length === 0 &&
        dashAsB.json?.data?.rentals?.borrowed?.length === 1 &&
        String(dashAsB.json?.data?.userId) === String(studentB._id) &&
        String(dashAsA.json?.data?.userId) === String(studentA._id) &&
        overviewAsA.status === 403,
      "GET /api/analytics/user-dashboard ignores spoofed query params and /overview rejects non-admin (403)"
    );

    // --- B2: Server-side XSS bracket rejection (< >) & length limits on onboarding ---
    const incompleteUser = await User.create({
      name: "Quiz Pending",
      email: "quizpending@college.edu",
      usn: "CS2026-109",
      role: "student",
      password: "Password@123",
      registrationCompleted: false,
      quizCompleted: false,
    });
    const obToken = generateOnboardingToken(incompleteUser);
    const validQuiz = { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["a"], 4: ["b"], 5: ["c"] };

    const xssNickRes = await apiReq(port, "POST", "/api/auth/register-step2", obToken, {
      preferredName: '<img src=x onerror="window.__xss=1">',
      bio: "Safe bio here",
      quizAnswers: validQuiz,
    });
    const xssBioRes = await apiReq(port, "POST", "/api/auth/register-step2", obToken, {
      preferredName: "SafeNick",
      bio: '<script>window.__xss=2</script>',
      quizAnswers: validQuiz,
    });
    const longNickRes = await apiReq(port, "POST", "/api/auth/register-step2", obToken, {
      preferredName: "N".repeat(41),
      bio: "Safe bio",
      quizAnswers: validQuiz,
    });
    const longBioRes = await apiReq(port, "POST", "/api/auth/register-step2", obToken, {
      preferredName: "SafeNick",
      bio: "B".repeat(301),
      quizAnswers: validQuiz,
    });
    assert(
      xssNickRes.status === 400 && xssBioRes.status === 400 && longNickRes.status === 400 && longBioRes.status === 400,
      "B2: POST /api/auth/register-step2 returns 400 for '<' '>' or over-length preferredName (>40) / bio (>300)"
    );

    await CollegeStudent.create({
      name: "G Student",
      email: "g@college.edu",
      usn: "CS2026-110",
      dob: "2004-05-05",
      active: true,
    });
    const gToken = signGoogleOnboardingToken({ email: "g@college.edu", name: "G Student", googleId: "gid-b2-1" });
    const gXssRes = await apiReq(port, "POST", "/api/auth/complete-onboarding", gToken, {
      name: "G Student",
      usn: "CS2026-110",
      dob: "2004-05-05",
      preferredName: "<b>Bad</b>",
      bio: "Clean bio text",
      quizAnswers: validQuiz,
    });
    const gXssBioRes = await apiReq(port, "POST", "/api/auth/complete-onboarding", gToken, {
      name: "G Student",
      usn: "CS2026-110",
      dob: "2004-05-05",
      preferredName: "GoodNick",
      bio: "<svg onload=alert(1)>",
      quizAnswers: validQuiz,
    });
    assert(
      gXssRes.status === 400 && gXssBioRes.status === 400,
      "B2: POST /api/auth/complete-onboarding returns 400 when preferredName or bio contains '<' or '>'"
    );

    // --- B3 & B4: Public GET /api/books + Analytics 'received' overdue + 'refunded' depositsReturned ---
    const publicBooksRes = await apiReq(port, "GET", "/api/books");
    assert(
      publicBooksRes.status === 200 && Array.isArray(publicBooksRes.json?.data) && publicBooksRes.json.data.length >= 1 &&
        indexHtml.includes("const PUBLIC_VIEWS = ['home', 'browse']") &&
        indexHtml.includes(":not(#navBrowse)"),
      "B3: GET /api/books is public (200) without Authorization and frontend guest gate allows public catalog browsing"
    );

    const adminUser = await User.create({
      name: "Admin Test",
      email: "admb4@college.edu",
      staffId: "ADM-901",
      role: "admin",
      password: "Password@123",
      registrationCompleted: true,
    });
    const adminToken = generateToken(adminUser);

    await Rental.findByIdAndUpdate(rentalB._id, {
      $set: { status: "received", dueDate: new Date(Date.now() - 3 * 86400000) },
    });
    await Transaction.create({
      user: studentB._id,
      rental: rentalB._id,
      book: bookB._id,
      type: "deposit_refund",
      amount: 120,
      status: "refunded",
      transactionRef: "TXN-REFUND-B4",
    });

    const overviewAdmin = await apiReq(port, "GET", "/api/analytics/overview", adminToken);
    const dashB4 = await apiReq(port, "GET", "/api/analytics/user-dashboard", tokenB);
    assert(
      overviewAdmin.status === 200 &&
        Array.isArray(overviewAdmin.json?.data?.overdueRentals) &&
        overviewAdmin.json.data.overdueRentals.some((r) => String(r._id) === String(rentalB._id)),
      "B4: GET /api/analytics/overview includes past-due 'received' rentals in overdueRentals"
    );
    assert(
      dashB4.status === 200 &&
        dashB4.json?.data?.summary?.depositsReturned === 120 &&
        dashB4.json?.data?.summary?.depositsHeld === 0 &&
        dashB4.json?.data?.records?.rentals?.[0]?.depositReturned === 120,
      "B4: GET /api/analytics/user-dashboard counts status='refunded' deposit_refund transactions in depositsReturned"
    );
  } finally {
    emailService.recentNotifications.length = 0;
    await new Promise((resolve) => apiSrv.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
  }

  // --- B1: Onboarding token stored in sessionStorage only & auto-resumes via /onboarding/status ---
  assert(
    bridgeSrc.includes('sessionStorage.setItem(ONBOARDING_TOKEN_KEY') &&
      !bridgeSrc.includes('localStorage.setItem(ONBOARDING_TOKEN_KEY') &&
      !bridgeSrc.includes("localStorage.getItem('booknexus_onboarding_token')") &&
      bridgeSrc.includes('/auth/onboarding/status') &&
      bridgeSrc.includes('Your 30-minute sign-up session expired. Please start again.'),
    "B1: onboardingToken uses sessionStorage only, resumes via /onboarding/status, and handles 401 expiry cleanly"
  );

  let resumeCalledUrl = "";
  const b1El = { value: "", textContent: "", hidden: true, style: {}, dataset: {}, classList: { add: noop2, remove: noop2, contains: () => false, toggle: noop2 }, setAttribute: noop2, getAttribute: () => null, removeAttribute: noop2, addEventListener: noop2, querySelector: () => null, querySelectorAll: () => [], closest: () => null, appendChild: noop2, insertBefore: noop2, insertAdjacentHTML: noop2 };
  const b1Els = { nxlNick: { ...b1El }, nxlBio: { ...b1El }, nxlNwEm: { ...b1El }, nxaBanner: { ...b1El } };
  const b1Win = {
    document: {
      readyState: "complete", body: { ...b1El }, head: { ...b1El }, documentElement: { ...b1El },
      getElementById: (id) => b1Els[id] || null, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ ...b1El }), addEventListener: noop2,
    },
    location: { protocol: "http:", hostname: "localhost", port: "5055", origin: "http://localhost:5055", pathname: "/", search: "", hash: "" },
    localStorage: { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; }, clear() { this._s = {}; } },
    sessionStorage: {
      _s: {
        booknexus_onboarding_token: "header." + Buffer.from(JSON.stringify({ purpose: "onboarding", exp: Math.floor(Date.now() / 1000) + 1200 })).toString("base64") + ".sig",
        booknexus_onboarding_draft: JSON.stringify({ flow: "email", step: 2, preferredName: "Alex", bio: "CS reader", quizAnswers: { 0: ["b"], 1: ["c"], 2: ["a"], 3: ["e"], 4: ["c"], 5: ["b"] } })
      },
      getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; }, clear() { this._s = {}; }
    },
    navigator: {}, history: { replaceState: noop2 },
    fetch: async (url) => {
      const u = String(url);
      if (u.includes("/onboarding/status")) {
        resumeCalledUrl = u;
        return { ok: true, status: 200, json: async () => ({ success: true, data: { email: "alex@college.edu", name: "Alex", usn: "CS2026-201", dob: "2004-01-01" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    },
    setTimeout: () => 0, clearTimeout: noop2, setInterval: () => 0, clearInterval: noop2, addEventListener: noop2,
    console: { log: noop2, warn: noop2, error: noop2 },
  };
  b1Win.window = b1Win;
  b1Win.atob = (s) => Buffer.from(s, "base64").toString("binary");
  vm.runInContext(bridgeSrc, vm.createContext(b1Win));
  await new Promise((r) => setTimeout(r, 20));
  assert(
    resumeCalledUrl.includes("/api/auth/onboarding/status") &&
      b1Els.nxlNick.value === "Alex" &&
      b1Els.nxlBio.value === "CS reader" &&
      b1Win.__googleQuizAnswers?.[0]?.[0] === "b",
    "B1: runtime reload resumes quiz from /onboarding/status and restores nick, bio, and quiz answers"
  );

  // --- B2 Frontend HTML Escaping ---
  const arSrc = fs.readFileSync(path.resolve(__dirname, "../frontend/js/authRequests.js"), "utf8");
  const arCtx = {};
  arCtx.window = arCtx;
  arCtx.globalThis = arCtx;
  vm.runInContext(arSrc, vm.createContext(arCtx));
  const escaped = arCtx.AuthRequests.escapeHtml('<img src=x onerror="window.__xss=1">');
  assert(
    escaped === "&lt;img src=x onerror=&quot;window.__xss=1&quot;&gt;" &&
      arCtx.nxEscapeHtml("<script>") === "&lt;script&gt;" &&
      !escaped.includes("<") &&
      !escaped.includes(">") &&
      bridgeSrc.includes("sanitizeEmailHtml(notif.html)") &&
      indexHtml.includes("E_HTML(msg)"),
    "B2: AuthRequests.escapeHtml / window.nxEscapeHtml escapes HTML meta-characters and frontend sinks apply escaping/sanitization"
  );

  // --- B5: routeTable.js per-method guards & dynamic retired route detection ---
  const { generateRouteTable } = require("../backend/scripts/routeTable");
  const rt = await generateRouteTable();
  const getBooksRow = rt.rows.find((r) => r.method === "GET" && r.path === "/api/books");
  const postBooksRow = rt.rows.find((r) => r.method === "POST" && r.path === "/api/books");
  const retiredGoogleRow = rt.rows.find((r) => r.method === "POST" && r.path === "/api/auth/google");
  const retiredRegRow = rt.rows.find((r) => r.method === "POST" && r.path === "/api/auth/register");
  assert(
    rt.flaggedCount === 0 &&
      getBooksRow?.guards.length === 0 &&
      getBooksRow?.status === "PUBLIC" &&
      postBooksRow?.guards.includes("protect") &&
      postBooksRow?.guards.includes("authorize") &&
      retiredGoogleRow?.status === "RETIRED (410)" &&
      retiredRegRow?.status === "RETIRED (403)",
    "B5: routeTable.js reports GET /api/books as PUBLIC (none), POST /api/books as protect+authorize, and probes retired routes dynamically"
  );

  // --- B6: Production CLIENT_URL empty startup warning & README CORS docs ---
  const { warnIfMissingClientUrlInProd } = require("../backend/config/corsOptions");
  const warnedMsgs = [];
  const didWarnEmptyProd = warnIfMissingClientUrlInProd(
    { NODE_ENV: "production", CLIENT_URL: "" },
    { warn: (m) => warnedMsgs.push(m) }
  );
  const didWarnSetProd = warnIfMissingClientUrlInProd(
    { NODE_ENV: "production", CLIENT_URL: "https://booknexus.example.com" },
    { warn: (m) => warnedMsgs.push(m) }
  );
  const readmeSrc = fs.readFileSync(path.resolve(__dirname, "../README.md"), "utf8");
  assert(
    didWarnEmptyProd === true &&
      !didWarnSetProd &&
      warnedMsgs.length === 1 &&
      warnedMsgs[0].includes("CLIENT_URL") &&
      serverSrc.includes("warnIfMissingClientUrlInProd") &&
      readmeSrc.includes("CLIENT_URL") &&
      readmeSrc.toLowerCase().includes("comma-separated"),
    "B6: warnIfMissingClientUrlInProd warns when CLIENT_URL is empty in production and README documents exact-origin CORS"
  );

  // --- B7: Logout toast + suspended user open-tab 401 recovery ---
  let b7Toasts = [];
  let b7OpenedModal = "";
  const b7El = { value: "", textContent: "", hidden: true, style: {}, dataset: {}, classList: { add: noop2, remove: noop2, contains: () => false, toggle: noop2 }, setAttribute: noop2, getAttribute: () => null, removeAttribute: noop2, addEventListener: noop2, querySelector: () => null, querySelectorAll: () => [], closest: () => null, appendChild: noop2, insertBefore: noop2, insertAdjacentHTML: noop2 };
  const b7Win = {
    document: {
      readyState: "complete", body: { ...b7El }, head: { ...b7El }, documentElement: { ...b7El },
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ ...b7El }), addEventListener: noop2,
    },
    location: { protocol: "http:", hostname: "localhost", port: "5055", origin: "http://localhost:5055", pathname: "/", search: "", hash: "" },
    localStorage: {
      _s: { booknexus_token: "live-session-jwt", currentUser: JSON.stringify({ name: "Active User", email: "active@college.edu" }) },
      getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; }, clear() { this._s = {}; }
    },
    sessionStorage: { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); }, removeItem(k) { delete this._s[k]; }, clear() { this._s = {}; } },
    navigator: {}, history: { replaceState: noop2 },
    currentUser: { name: "Active User", email: "active@college.edu" },
    showToast: (m) => { b7Toasts.push(String(m)); },
    openModal: (id) => { b7OpenedModal = id; },
    clearDashboardUi: noop2,
    fetch: async (url) => {
      if (String(url).includes("/api/rentals")) {
        return {
          ok: false,
          status: 401,
          clone() { return this; },
          json: async () => ({ success: false, message: "This account is unavailable or suspended." })
        };
      }
      return { ok: true, status: 200, clone() { return this; }, json: async () => ({ success: true, data: [] }) };
    },
    setTimeout: () => 0, clearTimeout: noop2, setInterval: () => 0, clearInterval: noop2, addEventListener: noop2,
    console: { log: noop2, warn: noop2, error: noop2 },
  };
  b7Win.window = b7Win;
  vm.runInContext(bridgeSrc, vm.createContext(b7Win));
  b7Win.nxSignOut(true);
  const hadLogoutToast = b7Toasts.includes("Signed out on all your devices.");
  b7Toasts = [];
  b7Win.localStorage.setItem("booknexus_token", "live-session-jwt-2");
  await b7Win.fetch("/api/rentals");
  assert(
    hadLogoutToast &&
      !b7Win.localStorage.getItem("booknexus_token") &&
      b7OpenedModal === "authModal" &&
      b7Toasts.some((m) => /suspended/i.test(m)),
    "B7: nxSignOut shows 'Signed out on all your devices.' and open-tab 401 clears session + returns to authModal"
  );

  // --- B8: check-email existing user routing, Google verify-identity, z-200 stacking & staff role switch ---
  assert(
    bridgeSrc.includes("data.status === 'existing'") &&
      bridgeSrc.includes("data.maskedUsn") &&
      bridgeSrc.includes("wasOpenBeforeNumMatch") &&
      bridgeSrc.includes("z-[200]") &&
      bridgeSrc.includes("/auth/onboarding/verify-identity") &&
      bridgeSrc.includes("window.__openingCreateAccount = true;") &&
      bridgeSrc.includes("window.nxaRole = function") &&
      bridgeSrc.includes("window.__currentAuthEmail || `${rawId.toLowerCase()}@college.edu`"),
    "E2E fixes: bridge.js covers existing check-email, Google verify-identity, z-[200] stacking, expired banner, and staff nxaRole/nxaDoSt"
  );

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exit(1);
});
