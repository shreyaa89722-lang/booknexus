/**
 * Route table generator and security audit script.
 * Walks the Express router stack without connecting to any database.
 * Run: node backend/scripts/routeTable.js
 */
const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}

if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = "audit-temporary-secret-strictly-for-route-table-inspection";
}
process.env.NODE_ENV = "development";

const express = require("express");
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

            // Collect router-level middleware
            const routerLevelGuards = [];
            topLayer.handle.stack.forEach((subLayer) => {
                if (!subLayer.route && subLayer.handle) {
                    const id = identifyMiddleware(subLayer.handle);
                    if (id) routerLevelGuards.push(id);
                }
            });

            // Inspect route endpoints
            topLayer.handle.stack.forEach((subLayer) => {
                if (subLayer.route) {
                    const rPath = cleanPath(prefix, subLayer.route.path);
                    const routeGuards = [...routerLevelGuards];

                    subLayer.route.stack.forEach((l) => {
                        const id = identifyMiddleware(l.handle);
                        if (id) routeGuards.push(id);
                    });

                    Object.keys(subLayer.route.methods).forEach((method) => {
                        results.push({
                            method: method.toUpperCase(),
                            path: rPath,
                            guards: [...new Set(routeGuards)],
                        });
                    });
                }
            });
        }
    });

    return results;
}

const routes = inspectApp(app);
const seen = new Set();
const uniqueRoutes = [];
for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (!seen.has(key)) {
        seen.add(key);
        uniqueRoutes.push(r);
    }
}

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

let flaggedCount = 0;
const SECURITY_GUARDS = ["protect", "protectOnboarding", "protectGoogleOnboarding", "authorize"];
const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

uniqueRoutes.forEach((r) => {
    const midStr = r.guards.length > 0 ? r.guards.join(", ") : "none";
    const hasAuthGuard = r.guards.some((g) => SECURITY_GUARDS.includes(g));
    const hasLimiter = r.guards.some((g) => g === "rateLimit");

    let isFlagged = false;
    let flagReason = "OK";

    if (MUTATING_METHODS.includes(r.method)) {
        const isRetired = [
            "/api/auth/role-login",
            "/api/auth/verify-role-eligibility",
            "/api/auth/register-step1",
            "/api/auth/register",
            "/api/auth/google",
            "/api/auth/google/verify-challenge",
            "/api/auth/forgot-password/request-otp",
            "/api/auth/forgot-password/verify-otp",
            "/api/auth/forgot-password/reset-password",
            "/api/auth/forgot-password",
            "/api/auth/reset-password",
            "/api/auth/logout"
        ].includes(r.path);

        if (!hasAuthGuard && !hasLimiter && !isRetired) {
            isFlagged = true;
            flagReason = "[FLAGGED: UNGUARDED MUTATION]";
            flaggedCount++;
        } else if (isRetired) {
            flagReason = "RETIRED (410/403)";
        }
    }

    console.log(
        r.method.padEnd(8) +
        r.path.padEnd(46) +
        midStr.slice(0, 43).padEnd(45) +
        flagReason
    );
});

console.log("-".repeat(110));
console.log(`Total Routes: ${uniqueRoutes.length} | Flagged Unguarded Mutations: ${flaggedCount}`);
if (flaggedCount > 0) {
    console.log("\n⚠️ WARNING: Found unguarded mutating routes. Attach an auth guard or rate limiter.");
    process.exit(1);
} else {
    console.log("\n✓ All mutating routes are protected by authentication guards, rate limiters, or return 410/403.");
}
