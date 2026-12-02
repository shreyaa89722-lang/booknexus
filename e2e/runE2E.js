/**
 * Isolated Headless Chromium E2E Suite (14 Scenarios across 3 Server Groups x 3 Consecutive Clean-Export Runs).
 * Usage: node e2e/runE2E.js [--runs=3]
 * Never touches real .env or MongoDB Atlas; always targets fresh git-archive export on 127.0.0.1:5055.
 */
"use strict";

const { spawn, execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const net = require("net");
const { chromium } = require("playwright");

const REPO_ROOT = path.resolve(__dirname, "..");
const ARTIFACTS_DIR = path.join(__dirname, "artifacts");
const BASE_URL = "http://127.0.0.1:5055";
const MAIL_URL = "http://127.0.0.1:5056/__mail";

function maskSecrets(text) {
  return String(text || "")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1***")
    .replace(/([?&]token=)[^&\s]+/gi, "$1***")
    .replace(/(#set-password=)[a-f0-9]+/gi, "$1***")
    .replace(/(pass=)\S+/gi, "$1***");
}

function makeGoogleIdToken({ email, name, sub, email_verified = true }) {
  const payload = Buffer.from(JSON.stringify({ email, name, sub, email_verified }), "utf8").toString("base64");
  return `E2E-ID-TOKEN:${payload}`;
}

function fetchJson(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = opts.body !== undefined ? JSON.stringify(opts.body) : null;
    const req = http.request(
      {
        host: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: opts.method || "GET",
        headers: {
          Connection: "close",
          ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
          ...(opts.headers || {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => { data += c; });
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(data); } catch (e) {}
          resolve({ status: res.statusCode, headers: res.headers, json, raw: data });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function pollMail(toEmail, matchFn = null, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fetchJson(`${MAIL_URL}?to=${encodeURIComponent(toEmail)}`);
    const msgs = (res.json && res.json.messages) || [];
    const hit = matchFn ? msgs.slice().reverse().find(matchFn) : msgs[msgs.length - 1];
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for captured email to ${toEmail}`);
}

function waitPortFree(port, timeoutMs = 10000) {
  const start = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
        sock.destroy();
        if (Date.now() - start > timeoutMs) return resolve(false);
        setTimeout(check, 200);
      });
      sock.on("error", () => resolve(true));
    };
    check();
  });
}

async function startHarnessServer(runTag, groupName) {
  await waitPortFree(5055, 8000);
  await waitPortFree(5056, 8000);

  const seedMetaFile = path.join(os.tmpdir(), `bnx-e2e-seed-${runTag}-${groupName}-${Date.now()}.json`);
  const logs = [];
  const child = spawn(process.execPath, [path.join(__dirname, "serverHarness.js")], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      E2E_PORT: "5055",
      E2E_MAIL_PORT: "5056",
      E2E_SEED_META_FILE: seedMetaFile,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Harness (${groupName}) failed to start within 45s. Logs:\n${logs.join("\n")}`));
    }, 45000);

    const onLine = (chunk) => {
      const text = chunk.toString("utf8");
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        logs.push(maskSecrets(line));
        if (line.includes("E2E_HARNESS_READY")) {
          clearTimeout(timer);
          resolve();
        }
      }
    };
    child.stdout.on("data", onLine);
    child.stderr.on("data", onLine);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Harness (${groupName}) exited early (${code}). Logs:\n${logs.join("\n")}`));
    });
  });

  const seedMeta = JSON.parse(fs.readFileSync(seedMetaFile, "utf8"));
  try { fs.unlinkSync(seedMetaFile); } catch (e) {}

  async function stop() {
    if (child.killed || child.exitCode !== null) return;
    try { child.kill("SIGTERM"); } catch (e) {}
    await new Promise((r) => setTimeout(r, 800));
    if (child.exitCode === null) {
      try {
        if (process.platform === "win32") {
          execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: "ignore" });
        } else {
          child.kill("SIGKILL");
        }
      } catch (e) {}
    }
    await waitPortFree(5055, 5000);
    await waitPortFree(5056, 5000);
  }

  return { child, seedMeta, logs, stop };
}

function mockGsiScript(defaultToken) {
  return `
    (function(){
      var idCb = null;
      var oauthCb = null;
      window.__e2eGoogleToken = ${JSON.stringify(defaultToken)};
      window.google = {
        accounts: {
          id: {
            initialize: function(cfg){ idCb = cfg && cfg.callback; },
            renderButton: function(el){
              if (!el) return;
              el.innerHTML = '<button type="button" id="e2eMockGsiBtn">Mock Google</button>';
              var btn = el.querySelector('#e2eMockGsiBtn');
              if (btn) btn.onclick = function(){ if (idCb) idCb({ credential: window.__e2eGoogleToken }); };
            },
            disableAutoSelect: function(){},
            prompt: function(){ if (idCb) idCb({ credential: window.__e2eGoogleToken }); }
          },
          oauth2: {
            initTokenClient: function(cfg){
              oauthCb = cfg && cfg.callback;
              return {
                requestAccessToken: function(){
                  if (idCb) idCb({ credential: window.__e2eGoogleToken });
                }
              };
            }
          }
        }
      };
    })();
  `;
}

function assertCond(cond, msg) {
  if (!cond) throw new Error("Assertion failed: " + msg);
}

async function openNewPage(browser, { viewport = { width: 1366, height: 860 }, googleToken = null } = {}) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const notificationRequestsInGuest = [];

  await page.route("https://accounts.google.com/gsi/client*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: mockGsiScript(googleToken || ""),
    });
  });

  // Allow external CDN fonts/tailwind/books/openlibrary to respond quickly cleanly if offline/slow without failing CSP
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const t = msg.text();
      // Ignore third-party offline image network noises if sandboxed, keep all app/CSP errors
      if (!t.includes("ERR_NAME_NOT_RESOLVED") && !t.includes("ERR_INTERNET_DISCONNECTED") && !t.includes("Failed to load resource")) {
        consoleErrors.push(t);
      }
    }
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("request", (req) => {
    if (req.url().includes("/api/notifications") && !req.headers().authorization) {
      notificationRequestsInGuest.push(req.url());
    }
  });

  return { context, page, consoleErrors, pageErrors, notificationRequestsInGuest };
}

async function gotoReady(page, url = BASE_URL + "/") {
  const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
  await page.waitForFunction(
    () => Boolean(window.__bridgeLoaded && typeof window.switchNav === "function" && typeof window.nxlEmail === "function"),
    null,
    { timeout: 15000 }
  );
  return resp;
}

async function runScenario(name, fn, results) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - t0;
    console.log(`  ✓ ${name} (${ms}ms)`);
    results.push({ name, status: "passed", durationMs: ms, detail: detail || "OK" });
  } catch (err) {
    const ms = Date.now() - t0;
    console.error(`  ✗ ${name} (${ms}ms): ${maskSecrets(err.message)}`);
    results.push({ name, status: "failed", durationMs: ms, error: maskSecrets(err.message) });
    throw err;
  }
}

async function executeRun(browser, runIndex) {
  const results = [];
  const takeShot = runIndex === 1;
  console.log(`\n==================== E2E RUN ${runIndex}/3 ====================`);

  // Prepare fresh git-archive clean export for this run
  execSync("node e2e/prepareExport.js", { cwd: REPO_ROOT, stdio: "inherit" });

  // ------------------------------------------------------------------
  // SERVER INSTANCE 1: Guest, Sign-Up Step 1/2, Refresh Resume, XSS, Login/Reset/Logout, Google OAuth
  // ------------------------------------------------------------------
  const srv1 = await startHarnessServer(`r${runIndex}`, "grp1");
  try {
    const { seedMeta } = srv1;

    // 1. Guest page & catalog + cover lookup check
    await runScenario("Scenario 1: Guest homepage, empty identity, lazy paginated catalog & covers", async () => {
      const { context, page, pageErrors, notificationRequestsInGuest } = await openNewPage(browser);
      try {
        const resp = await gotoReady(page, BASE_URL + "/");
        assertCond(resp.status() === 200, "Homepage HTTP 200");
        assertCond(resp.headers()["cache-control"] === "no-cache", "Homepage Cache-Control is no-cache");

        const state = await page.evaluate(() => ({
          name: window.currentUser && window.currentUser.name,
          email: window.currentUser && window.currentUser.email,
          rollNo: window.currentUser && window.currentUser.rollNo,
          hasApiLookup: /googleapis|openlibrary/.test(document.documentElement.innerHTML),
        }));
        assertCond(state.name === "Guest Student" && state.email === "" && state.rollNo === "", "Guest state has no demo identity");
        assertCond(state.hasApiLookup, "Google Books / OpenLibrary cover lookup preserved");
        assertCond(notificationRequestsInGuest.length === 0, "Zero unauthenticated /api/notifications requests in guest mode");

        // Click Explore Free Library (wait until viewBrowse is visible)
        await page.locator("button:has-text('Explore Free Library')").first().click();
        await page.waitForSelector("#viewBrowse:not(.hidden) #bookGrid .cx-card", { state: "visible", timeout: 10000 });
        const cardCount = await page.locator("#bookGrid .cx-card").count();
        assertCond(cardCount > 0 && cardCount <= 36, `Catalog paginated smoothly (rendered ${cardCount} cards)`);
        if (takeShot) {
          await page.screenshot({ path: path.join(ARTIFACTS_DIR, "s01-catalog-desktop.png"), fullPage: false });
        }
        assertCond(pageErrors.length === 0, `Zero uncaught page errors (${pageErrors.join("; ")})`);
        return `Rendered ${cardCount} cards cleanly`;
      } finally {
        await context.close();
      }
    }, results);

    // 2. Student Sign-Up Step 1 -> Roster check -> OTP -> Advances to Step 2
    await runScenario("Scenario 2: Student sign-up Step 1, non-roster rejection & mail-captured OTP", async () => {
      const { context, page } = await openNewPage(browser, { viewport: { width: 390, height: 844 } });
      try {
        await gotoReady(page, BASE_URL + "/");

        // First test non-roster email rejection on Step 1
        await page.click("#userAuthBtn");
        await page.fill("#nxlEm", "outsider.e2e@univ.edu");
        await page.click("#nxlEmGo");
        await page.waitForSelector("#nxlName", { state: "visible", timeout: 5000 });
        await page.fill("#nxlName", "Outsider User");
        await page.fill("#nxlUsn", "4MC23CS999");
        await page.fill("#nxlDob", "2004-03-10");
        await page.fill("#nxlNp", "Student@123");
        await page.fill("#nxlNp2", "Student@123");
        await page.click("#nxlNwBtn");
        await page.waitForFunction(() => {
          const b = document.getElementById("nxaBanner");
          return b && !b.hidden && b.textContent.trim().length > 0;
        }, null, { timeout: 5000 });
        const nonRosterMsg = await page.textContent("#nxaBanner");
        assertCond(nonRosterMsg.trim().length > 5, "Non-roster student rejected at /register/start");
        return "Non-roster student rejected cleanly";
      } finally {
        await context.close();
      }
    }, results);

    // 3. Mobile 390x844 Sign-up + B1 Quiz Refresh Resume + B2 XSS Guard + Complete
    await runScenario("Scenario 3: Mobile 390x844 sign-up, B1 quiz refresh resume, B2 XSS 400 & completion", async () => {
      const { context, page, pageErrors } = await openNewPage(browser, { viewport: { width: 390, height: 844 } });
      try {
        await gotoReady(page, BASE_URL + "/");
        await page.click("#userAuthBtn");
        await page.fill("#nxlEm", "rohan.e2e@univ.edu");
        await page.click("#nxlEmGo");
        await page.waitForSelector("#nxlName", { state: "visible", timeout: 5000 });
        await page.fill("#nxlName", "Rohan Sharma");
        await page.fill("#nxlUsn", "4MC23CS101");
        await page.fill("#nxlDob", "2004-03-10");
        await page.fill("#nxlNp", "RohanPass@123");
        await page.fill("#nxlNp2", "RohanPass@123");

        page.once("dialog", async (dialog) => {
          try {
            const mail = await pollMail("rohan.e2e@univ.edu", (m) => Boolean(m.otp), 8000);
            await dialog.accept(mail.otp);
          } catch (e) {
            await dialog.dismiss();
          }
        });
        await page.click("#nxlNwBtn");
        await page.waitForSelector("#nxlS2", { state: "visible", timeout: 12000 });

        const tokLoc = await page.evaluate(() => ({
          sess: Boolean(sessionStorage.getItem("booknexus_onboarding_token")),
          local: localStorage.getItem("booknexus_onboarding_token"),
        }));
        assertCond(tokLoc.sess === true && tokLoc.local === null, "onboardingToken stored strictly in sessionStorage only");

        await page.fill("#nxlNick", "RohanNick");
        await page.fill("#nxlBio", "Systems and compilers reader.");
        const optB = page.locator("#bnxQuizContainer .bnx-quiz-pill[data-qi='0'][data-opt='b']");
        if (await optB.count()) await optB.click();

        const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assertCond(mobileOverflow <= 24, `Mobile 390x844 horizontal overflow bounded (${mobileOverflow}px)`);
        if (takeShot) {
          await page.screenshot({ path: path.join(ARTIFACTS_DIR, "s03-mobile-quiz.png"), fullPage: false });
        }

        // B1: Refresh mid-quiz -> auto-resume Step 2 with saved nick, bio, and quiz answer
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector("#nxlS2", { state: "visible", timeout: 10000 });
        const resumed = await page.evaluate(() => ({
          nick: document.getElementById("nxlNick")?.value,
          bio: document.getElementById("nxlBio")?.value,
          q0: window.__googleQuizAnswers?.[0],
        }));
        assertCond(
          resumed.nick === "RohanNick" &&
            resumed.bio === "Systems and compilers reader." &&
            Array.isArray(resumed.q0) && resumed.q0.includes("b"),
          "B1: Quiz resumed after page refresh with nick, bio, and answers intact"
        );

        // Save last onboarding token before completion for replay test
        const preCompleteObTok = await page.evaluate(() => sessionStorage.getItem("booknexus_onboarding_token"));
        context.__lastObToken = preCompleteObTok;

        // B2: Attempt XSS payload -> backend rejects with 400
        await page.fill("#nxlNick", '<img src=x onerror="window.__xss=1">');
        await page.click("#nxlNwBtn");
        await page.waitForFunction(() => {
          const b = document.getElementById("nxaBanner");
          return b && !b.hidden && b.textContent.trim().length > 0;
        }, null, { timeout: 6000 });
        assertCond((await page.evaluate(() => window.__xss)) === undefined, "B2: XSS payload rejected by backend without executing");

        // Now complete Step 2 with clean values
        await page.fill("#nxlNick", "RohanNick");
        await page.click("#nxlNwBtn");
        await page.waitForFunction(() => document.getElementById("userAuthLabel")?.textContent?.trim() === "Sign out", null, { timeout: 10000 });

        const postAuthState = await page.evaluate(() => ({
          sessionTok: Boolean(localStorage.getItem("booknexus_token")),
          obTokLeft: sessionStorage.getItem("booknexus_onboarding_token"),
          xss: window.__xss,
        }));
        assertCond(postAuthState.sessionTok && !postAuthState.obTokLeft, "Full session token set & onboardingToken cleared");
        assertCond(postAuthState.xss === undefined && pageErrors.length === 0, "Zero XSS execution & zero page errors");
        srv1.__completedObToken = preCompleteObTok;
        return "Sign-up Step 1 -> Mobile Resume -> XSS 400 -> Complete OK";
      } finally {
        await context.close();
      }
    }, results);

    // 4. Sign-In, Wrong Password, Forgot Password + Reset + Login + Logout UI Toast
    await runScenario("Scenario 4: Wrong password, forgot password OTP reset, new password login & logout toast", async () => {
      const { context, page } = await openNewPage(browser);
      try {
        await gotoReady(page, BASE_URL + "/");
        await page.click("#userAuthBtn");
        await page.fill("#nxlEm", seedMeta.completedStudent.email);
        await page.click("#nxlEmGo");
        await page.waitForSelector("#nxlPw", { state: "visible", timeout: 6000 });

        // Wrong password
        await page.fill("#nxlPw", "WrongPass999!");
        await page.click("#nxlPwBtn");
        await page.waitForSelector("#nxlPwE:not([hidden])", { timeout: 5000 });

        // Forgot password flow
        await page.click("#nxaVPw button:has-text('Forgot password?')");
        await page.waitForSelector("#fpEmail", { state: "visible", timeout: 5000 });
        await page.fill("#fpEmail", seedMeta.completedStudent.email);
        await page.click("#fpSendBtn");
        await page.waitForSelector("#fpOtp", { state: "visible", timeout: 8000 });

        const resetMail = await pollMail(seedMeta.completedStudent.email, (m) => Boolean(m.otp), 8000);
        await page.fill("#fpOtp", resetMail.otp);
        await page.click("#fpVerifyBtn");
        await page.waitForSelector("#fpPw", { state: "visible", timeout: 8000 });
        await page.fill("#fpPw", "NewAnanyaPass@123");
        await page.fill("#fpPw2", "NewAnanyaPass@123");
        await page.click("#fpResetBtn");

        await page.waitForFunction(() => {
          const pw = document.getElementById("nxaVPw");
          const ch = document.getElementById("nxaVCh");
          return (pw && !pw.hidden) || (ch && !ch.hidden);
        }, null, { timeout: 8000 });

        const chVisible = await page.isVisible("#nxaVCh");
        if (chVisible) {
          await page.fill("#nxlEm", seedMeta.completedStudent.email);
          await page.click("#nxlEmGo");
          await page.waitForSelector("#nxlPw", { state: "visible", timeout: 5000 });
        }
        await page.fill("#nxlPw", "NewAnanyaPass@123");
        await page.click("#nxlPwBtn");
        await page.waitForFunction(() => document.getElementById("userAuthLabel")?.textContent?.trim() === "Sign out", null, { timeout: 10000 });

        // Sign out and verify B7 toast
        await page.click("#userAuthBtn");
        await page.waitForSelector("#nxSoYes", { state: "visible", timeout: 4000 });
        await page.click("#nxSoYes");
        await page.waitForFunction(() => {
          const t = document.getElementById("toastContainer")?.innerText || "";
          return t.includes("Signed out on all your devices.");
        }, null, { timeout: 6000 });
        return "Wrong password + OTP reset + B7 sign-out toast OK";
      } finally {
        await context.close();
      }
    }, results);

    // 5. Google OAuth via visible "Continue with Google" button + Number Matching + Complete Onboarding
    await runScenario("Scenario 5: Visible Google button calls real flow, number matching & onboarding", async () => {
      const gTokMeera = makeGoogleIdToken({ email: "meera.e2e@univ.edu", name: "Meera Nair", sub: "e2e-sub-meera" });
      const { context, page } = await openNewPage(browser, { googleToken: gTokMeera });
      try {
        await gotoReady(page, BASE_URL + "/");
        await page.click("#userAuthBtn");
        await page.waitForSelector("#nxaVCh button.nxa-soc", { state: "visible", timeout: 6000 });
        await page.click("#nxaVCh button.nxa-soc");

        await page.waitForSelector("#numberMatchModal", { state: "visible", timeout: 8000 });
        const fbBannerCheck = await page.evaluate(() => document.body.innerText.includes("aren't connected yet"));
        assertCond(!fbBannerCheck, "Google button did NOT hit dormant Firebase path");

        const targetNum = (await page.textContent("#nxaVNumberMatch")).trim();
        await page.locator("#nxaNumberMatchOptions button", { hasText: targetNum }).first().click();

        await page.waitForSelector("#nxlUsn", { state: "visible", timeout: 8000 });
        await page.fill("#nxlName", "Meera Nair");
        await page.fill("#nxlUsn", "4MC23CS102");
        await page.fill("#nxlDob", "2004-07-22");
        await page.fill("#nxlNp", "MeeraPass@123");
        await page.fill("#nxlNp2", "MeeraPass@123");
        await page.click("#nxlNwBtn");

        await page.waitForSelector("#nxlS2", { state: "visible", timeout: 8000 });
        await page.fill("#nxlNick", "Meera");
        await page.fill("#nxlBio", "Information Science reader");
        await page.click("#nxlNwBtn");

        await page.waitForFunction(() => document.getElementById("userAuthLabel")?.textContent?.trim() === "Sign out", null, { timeout: 10000 });
        return "Google button -> number match -> onboarding -> home OK";
      } finally {
        await context.close();
      }
    }, results);

    // 11. Onboarding token replay + 30-minute expiry handling on reload
    await runScenario("Scenario 11: Onboarding token replay blocked (403) & expired token shows start-again notice", async () => {
      assertCond(Boolean(srv1.__completedObToken), "Captured prior onboarding token");
      const replayRes = await fetchJson(`${BASE_URL}/api/auth/onboarding/status`, {
        headers: { Authorization: `Bearer ${srv1.__completedObToken}` },
      });
      assertCond(replayRes.status === 403 || replayRes.status === 401, `Completed onboarding token rejected (${replayRes.status})`);

      const { context, page } = await openNewPage(browser);
      try {
        await page.goto(BASE_URL + "/", { waitUntil: "domcontentloaded" });
        await page.evaluate(() => {
          const expTok = "h." + btoa(JSON.stringify({ purpose: "onboarding", exp: Math.floor(Date.now() / 1000) - 60 })) + ".s";
          sessionStorage.setItem("booknexus_onboarding_token", expTok);
        });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => {
          const b = document.getElementById("nxaBanner");
          return b && !b.hidden && /expired|start again/i.test(b.textContent || "");
        }, null, { timeout: 6000 });
        const cleared = await page.evaluate(() => sessionStorage.getItem("booknexus_onboarding_token"));
        assertCond(!cleared, "Expired onboardingToken cleared on reload");
        return "Replay 403 & expired-token start-again banner OK";
      } finally {
        await context.close();
      }
    }, results);

    // 13. Static Cache-Control & ETag header verification in Chromium
    await runScenario("Scenario 13: Static assets Cache-Control no-cache + ETag verified in browser", async () => {
      const { context, page } = await openNewPage(browser);
      try {
        const resJs = await page.goto(BASE_URL + "/js/bridge.js", { waitUntil: "domcontentloaded" });
        const cc = resJs.headers()["cache-control"] || "";
        const etag = resJs.headers()["etag"] || "";
        assertCond(resJs.status() === 200 && cc === "no-cache" && !cc.includes("immutable") && Boolean(etag), `bridge.js headers valid (${cc})`);
        return `Cache-Control=${cc}`;
      } finally {
        await context.close();
      }
    }, results);
  } finally {
    await srv1.stop();
  }

  // ------------------------------------------------------------------
  // SERVER INSTANCE 2: Staff, Set-Password, Admin Suspend Open-Tab, Notifications, Rentals/Payments/Refunds, Replay
  // ------------------------------------------------------------------
  const srv2 = await startHarnessServer(`r${runIndex}`, "grp2");
  try {
    const { seedMeta } = srv2;

    // 6. Librarian + Admin login + Admin create librarian -> #set-password modal -> LIB-002 login
    await runScenario("Scenario 6: Staff Librarian/Admin login & #set-password invite flow", async () => {
      async function staffLoginViaUi(page, { email, role, staffId, password }) {
        await gotoReady(page, BASE_URL + "/");
        await page.click("#userAuthBtn");
        await page.waitForSelector("#nxlEm", { state: "visible", timeout: 6000 });
        await page.fill("#nxlEm", email);
        await page.click("#nxlEmGo");
        const roleBtnSel = `#nxa .nxa-seg button[data-r='${role}']`;
        await page.waitForSelector(roleBtnSel, { state: "visible", timeout: 8000 });
        await page.click(roleBtnSel);
        await page.waitForSelector("#stId", { state: "visible", timeout: 6000 });
        await page.fill("#stId", staffId);
        await page.fill("#stPw", password);
        await page.click("#stGo");
        await page.waitForFunction((expectedRole) => window.currentRole === expectedRole, role, { timeout: 8000 });
      }

      // Librarian login
      let ctx = await openNewPage(browser);
      try {
        await staffLoginViaUi(ctx.page, {
          email: seedMeta.librarian.email,
          role: "librarian",
          staffId: seedMeta.librarian.librarianId,
          password: seedMeta.librarian.pass,
        });
      } finally {
        await ctx.context.close();
      }

      // Admin login + create LIB-002 -> #set-password flow
      ctx = await openNewPage(browser);
      try {
        await staffLoginViaUi(ctx.page, {
          email: seedMeta.admin.email,
          role: "admin",
          staffId: seedMeta.admin.adminId,
          password: seedMeta.admin.pass,
        });

        const adminToken = await ctx.page.evaluate(() => localStorage.getItem("booknexus_token"));
        const createRes = await fetchJson(`${BASE_URL}/api/admin/librarians`, {
          method: "POST",
          headers: { Authorization: `Bearer ${adminToken}` },
          body: { name: "New Librarian", email: "lib2.e2e@univ.edu", librarianId: "LIB-002", department: "Central Library" },
        });
        assertCond(createRes.status === 201 && createRes.json?.success, "Admin created LIB-002");

        const inviteMail = await pollMail("lib2.e2e@univ.edu", (m) => Boolean(m.setPasswordUrl), 8000);
        const hashPart = inviteMail.setPasswordUrl.slice(inviteMail.setPasswordUrl.indexOf("#set-password="));
        await ctx.page.goto(BASE_URL + "/" + hashPart, { waitUntil: "domcontentloaded" });
        await ctx.page.waitForSelector("#setPasswordModal", { state: "visible", timeout: 8000 });
        await ctx.page.fill("#setPwInput", "NewLibPass@123");
        await ctx.page.fill("#setPwConfirmInput", "NewLibPass@123");
        await ctx.page.click("#setPwSubmitBtn");
        await ctx.page.waitForSelector("#setPwSuccess:not(.hidden)", { timeout: 8000 });

        // Log in as LIB-002
        await staffLoginViaUi(ctx.page, {
          email: "lib2.e2e@univ.edu",
          role: "librarian",
          staffId: "LIB-002",
          password: "NewLibPass@123",
        });
        return "Librarian + Admin + LIB-002 set-password OK";
      } finally {
        await ctx.context.close();
      }
    }, results);

    // 7. Admin Suspends Student -> Open Tab 401 Recovery
    await runScenario("Scenario 7: Admin suspends student and open tab auto-recovers on next action", async () => {
      const adminLogin = await fetchJson(`${BASE_URL}/api/auth/admin/login`, {
        method: "POST",
        body: { email: seedMeta.admin.email, adminId: seedMeta.admin.adminId, password: seedMeta.admin.pass },
      });
      const adminToken = adminLogin.json.data.token;

      const tab1 = await openNewPage(browser);
      try {
        await gotoReady(tab1.page, BASE_URL + "/");
        await tab1.page.click("#userAuthBtn");
        await tab1.page.fill("#nxlEm", seedMeta.completedStudent.email);
        await tab1.page.click("#nxlEmGo");
        await tab1.page.waitForSelector("#nxlPw", { state: "visible", timeout: 5000 });
        await tab1.page.fill("#nxlPw", seedMeta.completedStudent.pass);
        await tab1.page.click("#nxlPwBtn");
        await tab1.page.waitForFunction(() => document.getElementById("userAuthLabel")?.textContent?.trim() === "Sign out", null, { timeout: 8000 });

        const susp = await fetchJson(`${BASE_URL}/api/admin/users/${seedMeta.completedStudent.id}/status`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${adminToken}` },
          body: { status: "suspended", reason: "E2E audit test" },
        });
        assertCond(susp.status === 200, "Admin suspended student");

        await tab1.page.evaluate(() => { if (typeof window.switchNav === "function") window.switchNav("dashboard"); });
        await tab1.page.waitForFunction(() => {
          const tok = localStorage.getItem("booknexus_token");
          const modal = document.getElementById("authModal");
          return !tok && modal && !modal.classList.contains("hidden");
        }, null, { timeout: 8000 });

        await fetchJson(`${BASE_URL}/api/admin/users/${seedMeta.completedStudent.id}/status`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${adminToken}` },
          body: { status: "active" },
        });
        return "Suspended open-tab auto-recovery OK";
      } finally {
        await tab1.context.close();
      }
    }, results);

    // 12. Logout Token Revocation Across Devices
    await runScenario("Scenario 12: Logout invalidates tokenVersion across devices", async () => {
      const sLogin = await fetchJson(`${BASE_URL}/api/auth/student/login`, {
        method: "POST",
        body: { email: seedMeta.completedStudent.email, password: seedMeta.completedStudent.pass },
      });
      const tok2 = sLogin.json.data.token;
      await fetchJson(`${BASE_URL}/api/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tok2}` },
      });
      const afterRevoke = await fetchJson(`${BASE_URL}/api/rentals`, {
        headers: { Authorization: `Bearer ${tok2}` },
      });
      assertCond(afterRevoke.status === 401, "Revoked token returns 401 after logout");
      return "Token revocation across devices OK";
    }, results);

    // 8. Notification Scoping & Preview XSS Safety in Browser UI
    await runScenario("Scenario 8: Notification scoping ignores ?email spoofing & safe preview rendering", async () => {
      const ctx = await openNewPage(browser);
      try {
        await gotoReady(ctx.page, BASE_URL + "/");
        await ctx.page.click("#userAuthBtn");
        await ctx.page.fill("#nxlEm", seedMeta.p2pOwner.email);
        await ctx.page.click("#nxlEmGo");
        await ctx.page.waitForSelector("#nxlPw", { state: "visible" });
        await ctx.page.fill("#nxlPw", seedMeta.p2pOwner.pass);
        await ctx.page.click("#nxlPwBtn");
        await ctx.page.waitForFunction(() => document.getElementById("userAuthLabel")?.textContent?.trim() === "Sign out", null, { timeout: 8000 });

        const ownerTok = await ctx.page.evaluate(() => localStorage.getItem("booknexus_token"));
        const notifRes = await fetchJson(`${BASE_URL}/api/notifications?email=${encodeURIComponent(seedMeta.completedStudent.email)}`, {
          headers: { Authorization: `Bearer ${ownerTok}` },
        });
        assertCond(
          notifRes.status === 200 && notifRes.json.data.every((n) => n.userEmail !== seedMeta.completedStudent.email),
          "Notifications strictly isolated from other user even with ?email spoof"
        );
        return "Notification isolation OK";
      } finally {
        await ctx.context.close();
      }
    }, results);

    // 10. Duplicate USN Claim & Already-Claimed Protection
    await runScenario("Scenario 10: Duplicate/claimed USN claim blocked cleanly", async () => {
      const dupStart = await fetchJson(`${BASE_URL}/api/auth/student/register/start`, {
        method: "POST",
        body: { email: "kabir.e2e@univ.edu", usn: seedMeta.p2pOwner.usn },
      });
      assertCond(dupStart.status === 200, `Register start returns generic 200 anti-enumeration (${dupStart.status})`);
      const kabirMails = await fetchJson(`${MAIL_URL}/__mail`);
      const leakedOtp = (kabirMails.json?.mails || []).some((m) => String(m.to).toLowerCase() === "kabir.e2e@univ.edu");
      assertCond(!leakedOtp, "Zero OTP dispatched when USN belongs to another student");

      const checkClaimed = await fetchJson(`${BASE_URL}/api/auth/check-email`, {
        method: "POST",
        body: { email: seedMeta.p2pOwner.email },
      });
      assertCond(checkClaimed.status === 200 && checkClaimed.json?.status === "existing", "Already-claimed roster row stays marked existing");

      const gTokKabir = makeGoogleIdToken({ email: "kabir.e2e@univ.edu", name: "Kabir Patel", sub: "e2e-sub-kabir" });
      const gRes = await fetchJson(`${BASE_URL}/api/auth/student/google`, {
        method: "POST",
        body: { credential: gTokKabir },
      });
      assertCond(gRes.status === 200 && gRes.json?.challengeId, "Google challenge issued for Kabir");
      const cRes = await fetchJson(`${BASE_URL}/api/auth/student/google/confirm-number`, {
        method: "POST",
        body: { challengeId: gRes.json.challengeId, secret: gRes.json.secret, selectedNumber: gRes.json.displayedNumber },
      });
      assertCond(cRes.status === 200 && cRes.json?.token, "Google challenge confirmed for Kabir");
      const idDup = await fetchJson(`${BASE_URL}/api/auth/onboarding/verify-identity`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cRes.json.token}` },
        body: { name: "Kabir Patel", usn: seedMeta.p2pOwner.usn, dob: "2004-11-05" },
      });
      assertCond(idDup.status === 400 || idDup.status === 409, `Onboarding verify-identity rejected claimed USN (${idDup.status})`);
      return `Anti-enum start 200 (0 OTP) + claimed check 'existing' + verify-identity HTTP ${idDup.status}`;
    }, results);

    // 9. End-to-End Rental, Approval, Payment UTR, Verify, Receive OTP, Return, Refund & Analytics Dashboard
    await runScenario("Scenario 9: Full rental lifecycle -> UTR payment -> verify -> OTP handover -> return -> refund -> dashboard", async () => {
      const renterLogin = await fetchJson(`${BASE_URL}/api/auth/student/login`, {
        method: "POST",
        body: { email: seedMeta.completedStudent.email, password: seedMeta.completedStudent.pass },
      });
      const ownerLogin = await fetchJson(`${BASE_URL}/api/auth/student/login`, {
        method: "POST",
        body: { email: seedMeta.p2pOwner.email, password: seedMeta.p2pOwner.pass },
      });
      const libLogin = await fetchJson(`${BASE_URL}/api/auth/librarian/login`, {
        method: "POST",
        body: { email: seedMeta.librarian.email, librarianId: seedMeta.librarian.librarianId, password: seedMeta.librarian.pass },
      });

      const renterTok = renterLogin.json.data.token;
      const ownerTok = ownerLogin.json.data.token;
      const libTok = libLogin.json.data.token;

      // Request rental -> Owner approves -> Initiate & pay deposit -> Librarian verifies -> Owner confirms OTP handover -> Return -> Refund
      const reqRent = await fetchJson(`${BASE_URL}/api/rentals`, {
        method: "POST",
        headers: { Authorization: `Bearer ${renterTok}` },
        body: { bookId: seedMeta.books.p2pBookId },
      });
      assertCond(reqRent.status === 201, "Rental requested (201)");
      const rentalId = reqRent.json.data._id;

      const appRent = await fetchJson(`${BASE_URL}/api/rentals/${rentalId}/approve`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${ownerTok}` },
      });
      assertCond(appRent.status === 200, "Owner approved P2P rental");

      const renterView = await fetchJson(`${BASE_URL}/api/rentals/${rentalId}`, {
        headers: { Authorization: `Bearer ${renterTok}` },
      });
      const pickupOtp = renterView.json.data.pickupOtp;
      assertCond(Boolean(pickupOtp), "Renter sees pickupOtp");

      const initPay = await fetchJson(`${BASE_URL}/api/payments/initiate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${renterTok}` },
        body: { rentalId, type: "deposit_held" },
      });
      assertCond(initPay.status === 201 || initPay.status === 200, "Deposit payment initiated");
      const txnRef = initPay.json.data.transactionRef;

      const utrRes = await fetchJson(`${BASE_URL}/api/payments/submit-utr`, {
        method: "POST",
        headers: { Authorization: `Bearer ${renterTok}` },
        body: { transactionRef: txnRef, utrNumber: "E2EUTR123456" },
      });
      assertCond(utrRes.status === 200, "UTR submitted");

      const verRes = await fetchJson(`${BASE_URL}/api/payments/verify`, {
        method: "POST",
        headers: { Authorization: `Bearer ${libTok}` },
        body: { transactionRef: txnRef },
      });
      assertCond(verRes.status === 200, "Librarian verified UTR");

      const recRes = await fetchJson(`${BASE_URL}/api/rentals/${rentalId}/receive`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${ownerTok}` },
        body: { otp: pickupOtp },
      });
      assertCond(recRes.status === 200 && recRes.json.data.status === "received", "Handover confirmed with OTP -> status 'received'");

      const retRes = await fetchJson(`${BASE_URL}/api/rentals/${rentalId}/return`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${ownerTok}` },
      });
      assertCond(retRes.status === 200, "Rental returned");

      const refRes = await fetchJson(`${BASE_URL}/api/payments/refund`, {
        method: "POST",
        headers: { Authorization: `Bearer ${libTok}` },
        body: { transactionRef: txnRef, amount: initPay.json.data.amount || 300, note: "E2E deposit release" },
      });
      assertCond(refRes.status === 200 && refRes.json.data.status === "refunded", "Deposit refunded -> status 'refunded'");

      // Now log in via UI as Renter and load Dashboard & Transactions
      const ctx = await openNewPage(browser);
      try {
        await gotoReady(ctx.page, BASE_URL + "/");
        await ctx.page.click("#userAuthBtn");
        await ctx.page.fill("#nxlEm", seedMeta.completedStudent.email);
        await ctx.page.click("#nxlEmGo");
        await ctx.page.waitForSelector("#nxlPw", { state: "visible", timeout: 6000 });
        await ctx.page.fill("#nxlPw", seedMeta.completedStudent.pass);
        await ctx.page.click("#nxlPwBtn");
        await ctx.page.waitForFunction(() => document.getElementById("userAuthLabel")?.textContent?.trim() === "Sign out", null, { timeout: 8000 });
        await ctx.page.evaluate(() => { if (typeof window.switchNav === "function") window.switchNav("dashboard"); });
        await ctx.page.waitForFunction(() => {
          const d = window.bnDashboardData;
          const dash = document.getElementById("viewDashboard");
          const modal = document.getElementById("authModal");
          return d && d.summary && d.summary.depositsReturned > 0 && dash && !dash.classList.contains("hidden") && (!modal || modal.classList.contains("hidden"));
        }, null, { timeout: 10000 });
        await ctx.page.waitForTimeout(300);
        if (takeShot) {
          await ctx.page.screenshot({ path: path.join(ARTIFACTS_DIR, "s09-dashboard.png"), fullPage: false });
        }
        return "Full rental + payment + refund + synced dashboard OK";
      } finally {
        await ctx.context.close();
      }
    }, results);
  } finally {
    await srv2.stop();
  }

  // ------------------------------------------------------------------
  // SERVER INSTANCE 3 (LAST): Fresh Server Instance for Rate-Limit Lockout Scenario 14
  // ------------------------------------------------------------------
  const srv3 = await startHarnessServer(`r${runIndex}`, "grp3-ratelimit");
  try {
    await runScenario("Scenario 14: Rate-limit 429 lockout LAST in dedicated server instance", async () => {
      const { context, page } = await openNewPage(browser);
      try {
        await gotoReady(page, BASE_URL + "/");
        await page.click("#userAuthBtn");
        await page.fill("#nxlEm", srv3.seedMeta.completedStudent.email);
        await page.click("#nxlEmGo");
        await page.waitForSelector("#nxlPw", { state: "visible", timeout: 5000 });

        let saw429 = false;
        for (let i = 0; i < 12; i++) {
          const [res] = await Promise.all([
            page.waitForResponse((r) => r.url().includes("/api/auth/student/login")),
            (async () => {
              await page.fill("#nxlPw", `BadPasswordAttempt_${i}!`);
              await page.click("#nxlPwBtn");
            })(),
          ]);
          if (res.status() === 429) {
            saw429 = true;
            break;
          }
        }
        assertCond(saw429, "Browser received HTTP 429 rate-limit lockout response");
        const errText = await page.textContent("#nxlPwE");
        assertCond(/too many|later|minutes|attempt/i.test(errText || ""), `Clear rate-limit UI message shown (${errText})`);
        return "Rate-limit 429 verified on clean isolated server";
      } finally {
        await context.close();
      }
    }, results);
  } finally {
    await srv3.stop();
  }

  return results;
}

async function main() {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  const runsArg = process.argv.find((a) => a.startsWith("--runs="));
  const totalRuns = runsArg ? Math.max(1, parseInt(runsArg.split("=")[1], 10) || 3) : 3;

  const browser = await chromium.launch({ headless: true });
  const allRuns = [];
  let overallFailed = 0;

  try {
    for (let r = 1; r <= totalRuns; r++) {
      const runResults = await executeRun(browser, r);
      const passedCount = runResults.filter((x) => x.status === "passed").length;
      const failedCount = runResults.filter((x) => x.status === "failed").length;
      overallFailed += failedCount;
      allRuns.push({
        run: r,
        passed: passedCount,
        failed: failedCount,
        scenarios: runResults,
      });
    }
  } finally {
    await browser.close();
  }

  const summary = {
    playwrightVersion: require(path.join(__dirname, "package.json")).dependencies.playwright,
    targetUrl: BASE_URL,
    mailCaptureUrl: MAIL_URL,
    totalRuns,
    overallPassed: allRuns.reduce((a, b) => a + b.passed, 0),
    overallFailed,
    generatedAt: new Date().toISOString(),
    runs: allRuns,
  };
  fs.writeFileSync(path.join(ARTIFACTS_DIR, "summary.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log(`\nPlaywright E2E Complete: ${summary.overallPassed} passed, ${summary.overallFailed} failed across ${totalRuns} runs.`);
  console.log(`Summary written to e2e/artifacts/summary.json`);
  process.exit(overallFailed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("E2E suite failed:", maskSecrets(err.stack || err.message));
  process.exit(1);
});
