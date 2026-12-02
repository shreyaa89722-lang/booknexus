/**
 * Route table generator and security audit script.
 * Walks the Express router stack without connecting to any database and
 * dynamically probes unguarded endpoints in memory to identify retired (410/403) routes.
 * Run: node backend/scripts/routeTable.js
 */
const path = require("path");
const http = require("http");
const backendNodeModules = path.resolve(__dirname, "../node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}

if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = "audit-temporary-secret-strictly-for-route-table-inspection";
}
process.env.NODE_ENV = "development";

const express = require("express");
const mongoose = require("mongoose");
const authMiddleware = require("../middleware/authMiddleware");

const authRoutes = require("../routes/authroutes");
const adminRoutes = require("../routes/adminRoutes");
const adminEmailRoutes = require("../routes/adminEmailRoutes");
const bookRoutes = require("../routes/bookroutes");
const rentalRoutes = require("../routes/rentalroutes");
const recommendationRoutes = require("../routes/recommendationRoutes");
const analyticsRoutes = require("../routes/analyticsRoutes");
const notificationRoutes = require("../routes/notificationRoutes");
const paymentRoutes = require("../routes/paymentRoutes");

function buildAuditApp() {
    const app = express();
    app.use(express.json());

    app.use("/api/auth", authRoutes);
    app.use("/api/admin", adminRoutes);
    app.use("/api/admin/emails", adminEmailRoutes);
    app.use("/api/books", bookRoutes);
    app.use("/api/rentals", rentalRoutes);
    app.use("/api/recommendations", recommendationRoutes);
    app.use("/api/analytics", analyticsRoutes);
    app.use("/api/notifications", notificationRoutes);
    app.use("/api/payments", paymentRoutes);
    return app;
}

function cleanPath(prefix, routePath) {
    let combined = (prefix + "/" + (routePath || "")).replace(/\/+/g, "/");
    if (combined.length > 1 && combined.endsWith("/")) combined = combined.slice(0, -1);
    return combined;
}

function identifyMiddleware(fn) {
    if (!fn) return null;
    if (fn === authMiddleware.protect) return "protect";
    if (fn === authMiddleware.protectOnboarding) return "protectOnboarding";
    if (fn === authMiddleware.protectGoogleOnboarding) return "protectGoogleOnboarding";

    const fnStr = fn.toString();
    const name = fn.name || "";

    if (name === "protect" || fnStr.includes("Not authorized, no token provided") || fnStr.includes("decoded.purpose !== \"session\"")) {
        return "protect";
    }
    if (name === "protectOnboarding" || fnStr.includes("onboarding token missing") || fnStr.includes("purpose !== \"onboarding\"")) {
        return "protectOnboarding";
    }
    if (name === "protectGoogleOnboarding" || fnStr.includes("Google onboarding token missing") || fnStr.includes("google_onboarding")) {
        return "protectGoogleOnboarding";
    }
    if (name === "authorize" || (fnStr.includes("User role") && fnStr.includes("not authorized")) || fnStr.includes("roles.includes(req.user.role)")) {
        return "authorize";
    }
    if (fn.resetKey || fnStr.includes("Too many") || fnStr.includes("rateLimit") || fnStr.includes("windowMs") || name.toLowerCase().includes("limit")) {
        return "rateLimit";
    }
    if (name && name !== "asyncUtilWrap" && name !== "anonymous") {
        return name;
    }
    return null;
}

function inspectApp(app) {
    const results = [];

    app._router.stack.forEach((topLayer) => {
        if (topLayer.name === "router" && topLayer.handle && topLayer.handle.stack) {
            let prefix = "";
            if (topLayer.regexp) {
                const src = topLayer.regexp.source;
                const match = src.match(/\\\/api\\\/([a-zA-Z0-9_\-\/]+)/);
                if (match) {
                    prefix = "/api/" + match[1].replace(/\\\//g, "/");
                }
            }

            // Collect router-level middleware (router.use(...))
            const routerLevelGuards = [];
            topLayer.handle.stack.forEach((subLayer) => {
                if (!subLayer.route && subLayer.handle) {
                    const id = identifyMiddleware(subLayer.handle);
                    if (id) routerLevelGuards.push(id);
                }
            });

            // Inspect each HTTP method independently using layer.method
            topLayer.handle.stack.forEach((subLayer) => {
                if (subLayer.route) {
                    const rPath = cleanPath(prefix, subLayer.route.path);
                    Object.keys(subLayer.route.methods).forEach((method) => {
                        const mLower = method.toLowerCase();
                        const methodGuards = [...routerLevelGuards];
                        subLayer.route.stack.forEach((l) => {
                            if (!l.method || l.method.toLowerCase() === mLower) {
                                const id = identifyMiddleware(l.handle);
                                if (id) methodGuards.push(id);
                            }
                        });
                        results.push({
                            method: method.toUpperCase(),
                            path: rPath,
                            guards: [...new Set(methodGuards)],
                        });
                    });
                }
            });
        }
    });

    const seen = new Set();
    const uniqueRoutes = [];
    for (const r of results) {
        const key = `${r.method} ${r.path}`;
        if (!seen.has(key)) {
            seen.add(key);
            uniqueRoutes.push(r);
        }
    }
    return uniqueRoutes;
}

function probeRouteInMemory(port, method, routePath) {
    return new Promise((resolve) => {
        const probePath = routePath.replace(/:[^/]+/g, "000000000000000000000000");
        const hasBody = method !== "GET" && method !== "HEAD";
        const payload = hasBody ? "{}" : null;
        const req = http.request(
            {
                host: "127.0.0.1",
                port,
                method,
                path: probePath,
                headers: {
                    Connection: "close",
                    ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
                },
            },
            (res) => {
                res.resume();
                res.on("end", () => resolve(res.statusCode));
            }
        );
        req.setTimeout(300, () => {
            req.destroy();
            resolve(null);
        });
        req.on("error", () => resolve(null));
        if (payload) req.write(payload);
        req.end();
    });
}

async function generateRouteTable() {
    const app = buildAuditApp();
    const uniqueRoutes = inspectApp(app);
    // Attach silent error middleware only after route inspection so probe 500s do not dump stack traces
    app.use((err, req, res, next) => {
        const status = res.statusCode && res.statusCode >= 400 ? res.statusCode : 500;
        if (!res.headersSent) res.status(status).json({ success: false, message: err.message });
    });
    const SECURITY_GUARDS = ["protect", "protectOnboarding", "protectGoogleOnboarding", "authorize"];
    const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

    // Probe unguarded endpoints without waiting on MongoDB buffering
    const prevBuffer = mongoose.get("bufferCommands");
    mongoose.set("bufferCommands", false);
    const srv = await new Promise((resolve) => {
        const s = http.createServer(app).listen(0, "127.0.0.1", () => resolve(s));
    });

    let flaggedCount = 0;
    const rows = [];
    try {
        const { port } = srv.address();
        for (const r of uniqueRoutes) {
            const hasAuthGuard = r.guards.some((g) => SECURITY_GUARDS.includes(g));
            const hasLimiter = r.guards.some((g) => g === "rateLimit");
            let status = "OK";

            if (!hasAuthGuard) {
                const probeStatus = (!hasLimiter) ? await probeRouteInMemory(port, r.method, r.path) : null;
                if (probeStatus === 410 || probeStatus === 403) {
                    status = `RETIRED (${probeStatus})`;
                } else if (MUTATING_METHODS.includes(r.method) && !hasLimiter) {
                    status = "[FLAGGED: UNGUARDED MUTATION]";
                    flaggedCount++;
                } else {
                    status = hasLimiter ? "PUBLIC (RATE-LIMITED)" : "PUBLIC";
                }
            }

            rows.push({
                method: r.method,
                path: r.path,
                guards: r.guards,
                midStr: r.guards.length > 0 ? r.guards.join(", ") : "none",
                status,
            });
        }
    } finally {
        await new Promise((resolve) => srv.close(resolve));
        mongoose.set("bufferCommands", prevBuffer);
    }

    return { rows, flaggedCount };
}

if (require.main === module) {
    generateRouteTable()
        .then(({ rows, flaggedCount }) => {
            console.log("===================================================================================================");
            console.log(" BOOKNEXUS API ROUTE & SECURITY MIDDLEWARE TABLE");
            console.log("===================================================================================================\n");
            console.log(
                "METHOD".padEnd(8) +
                "PATH".padEnd(46) +
                "SECURITY / MIDDLEWARE".padEnd(45) +
                "STATUS"
            );
            console.log("-".repeat(110));
            for (const r of rows) {
                console.log(
                    r.method.padEnd(8) +
                    r.path.padEnd(46) +
                    r.midStr.slice(0, 43).padEnd(45) +
                    r.status
                );
            }
            console.log("-".repeat(110));
            console.log(`Total Routes: ${rows.length} | Flagged Unguarded Mutations: ${flaggedCount}`);
            if (flaggedCount > 0) {
                console.log("\n⚠️ WARNING: Found unguarded mutating routes. Attach an auth guard or rate limiter.");
                process.exit(1);
            } else {
                console.log("\n✓ All mutating routes are protected by authentication guards, rate limiters, or return 410/403.");
                process.exit(0);
            }
        })
        .catch((err) => {
            console.error("Route table inspection failed:", err);
            process.exit(1);
        });
}

module.exports = { generateRouteTable, inspectApp, buildAuditApp };
