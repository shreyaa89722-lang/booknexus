// Suppress email sends in all test environments — must come before any require() of backend modules
process.env.RESEND_API_KEY = "";
process.env.RESEND_TEST_RECIPIENT = "";

const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
require("../backend/config/linuxCaseResolver");

// In-memory test environment
process.env.JWT_SECRET = "test-jwt-secret-very-long-at-least-32-chars-for-testing-stage3";
process.env.NODE_ENV = "test";

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const jwt = require("jsonwebtoken");

const User = require("../backend/models/user");
const authRoutes = require("../backend/routes/authroutes");
const { protect, protectOnboarding } = require("../backend/middleware/authMiddleware");
const { generateToken, generateOnboardingToken } = require("../backend/utils/generateToken");

async function runStage3PartATests() {
    console.log("====================================================");
    console.log("STAGE 3 PART A: Urgent Vulnerability & Onboarding Fixes");
    console.log("====================================================\n");

    let mongod;
    let server;
    let baseUrl;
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

    try {
        mongod = await MongoMemoryServer.create();
        await mongoose.connect(mongod.getUri());
        console.log(`Connected to in-memory MongoDB: ${mongoose.connection.host}/${mongoose.connection.name}`);

        const app = express();
        app.use(express.json());
        app.use("/api/auth", authRoutes);

        // Dummy protected dummy route to test protect middleware & query string bypass
        app.get("/api/rentals", protect, (req, res) => {
            res.json({ success: true, message: "Welcome to rentals list" });
        });

        // Dummy onboarding route to test protectOnboarding middleware
        app.post("/api/test-onboarding", protectOnboarding, (req, res) => {
            res.json({ success: true, message: "Onboarding access granted", userId: req.user._id });
        });

        // Error handler
        app.use((err, req, res, next) => {
            const statusCode = res.statusCode && res.statusCode !== 200 ? res.statusCode : 500;
            res.status(statusCode).json({ success: false, message: err.message });
        });

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, resolve));
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;

        async function apiReq(method, path, body = null, headers = {}) {
            const opts = {
                method,
                headers: { "Content-Type": "application/json", ...headers },
            };
            if (body) opts.body = JSON.stringify(body);
            const res = await fetch(`${baseUrl}${path}`, opts);
            const data = await res.json().catch(() => ({}));
            return { status: res.status, ok: res.ok, data };
        }

        // Seed test accounts in memory
        console.log("\n--- Seeding In-Memory Test Accounts ---");
        const incompleteStudent = await User.create({
            name: "Test Incomplete",
            email: "incomplete.student@univ.edu",
            usn: "CS2026-101",
            role: "student",
            password: "StudentPass@2026",
            accountStatus: "active",
            tokenVersion: 0,
            registrationCompleted: false,
            onboardingStep: "details",
        });

        const completedStudent = await User.create({
            name: "Test Completed",
            email: "completed.student@univ.edu",
            usn: "CS2026-102",
            role: "student",
            password: "StudentPass@2026",
            accountStatus: "active",
            tokenVersion: 0,
            registrationCompleted: true,
            onboardingStep: "completed",
        });

        const suspendedStudent = await User.create({
            name: "Test Suspended",
            email: "suspended.student@univ.edu",
            usn: "CS2026-103",
            role: "student",
            password: "StudentPass@2026",
            accountStatus: "suspended",
            tokenVersion: 0,
            registrationCompleted: false,
            onboardingStep: "details",
        });

        console.log("Seeded incomplete, completed, and suspended student accounts.");

        // ==========================================
        // TEST 1: register-step2 Account Takeover Prevention
        // ==========================================
        console.log("\n--- TEST 1: register-step2 Takeover Vulnerability Fixed ---");
        // Attacker attempts to take over incomplete account without token by sending email in body
        const takeoverAttempt = await apiReq("POST", "/api/auth/register-step2", {
            email: "incomplete.student@univ.edu",
            preferredName: "Hacker",
            bio: "Hijacked account",
            quizAnswers: { q1: "fiction", q2: "mystery", q3: "print", q4: "weekend", q5: "discussion", q6: "neutral" },
        });
        assert(takeoverAttempt.status === 401, "Attacker request without token is rejected with 401");
        assert(takeoverAttempt.data.message.includes("onboarding token"),
            "Error response confirms onboarding token is required (no email fallback)");

        // Confirm the target user document was NOT modified
        const freshTarget = await User.findById(incompleteStudent._id);
        assert(freshTarget.registrationCompleted === false,
            "Target account remains incomplete (not hijacked)");

        // ==========================================
        // TEST 2: Query-String Gate Bypass Prevention
        // ==========================================
        console.log("\n--- TEST 2: Query-String Bypass on protect Middleware ---");
        // Legacy session token for incomplete student
        const legacyIncompleteSessionToken = jwt.sign(
            { id: String(incompleteStudent._id), role: "student", tokenVersion: 0 },
            process.env.JWT_SECRET,
            { expiresIn: "7d" }
        );

        // Attempt bypass by appending ?x=/auth/me or ?x=/complete-onboarding to a protected route
        const bypassAttempt = await apiReq(
            "GET",
            "/api/rentals?bypass=/api/auth/me",
            null,
            { Authorization: `Bearer ${legacyIncompleteSessionToken}` }
        );
        assert(bypassAttempt.status === 403, "Query string '?bypass=/api/auth/me' does NOT bypass the gate (returns 403)");
        assert(bypassAttempt.data.message.includes("onboarding incomplete"),
            "Error confirms incomplete student cannot access rentals");

        const legitMeCheck = await apiReq(
            "GET",
            "/api/auth/me",
            null,
            { Authorization: `Bearer ${legacyIncompleteSessionToken}` }
        );
        assert(legitMeCheck.status === 200, "Exact allowlisted path /api/auth/me succeeds with 200 OK");

        // ==========================================
        // TEST 3: generateOnboardingToken Specifications & protect Rejection
        // ==========================================
        console.log("\n--- TEST 3: generateOnboardingToken & Purpose Validation ---");
        const onboardingToken = generateOnboardingToken(incompleteStudent);
        const decodedOnboarding = jwt.verify(onboardingToken, process.env.JWT_SECRET);

        assert(decodedOnboarding.purpose === "onboarding", "Token has purpose: 'onboarding'");
        assert(decodedOnboarding.id === String(incompleteStudent._id), "Token encodes user ID");
        assert(decodedOnboarding.role === "student", "Token encodes role: student");

        // Calculate token lifetime
        const lifetimeMinutes = (decodedOnboarding.exp - decodedOnboarding.iat) / 60;
        assert(lifetimeMinutes === 30, `Token expiry is exactly 30 minutes (actual: ${lifetimeMinutes}m)`);

        // protect MUST reject purpose: "onboarding" on standard routes
        const protectRejectOnboarding = await apiReq(
            "GET",
            "/api/rentals",
            null,
            { Authorization: `Bearer ${onboardingToken}` }
        );
        assert(protectRejectOnboarding.status === 401, "protect rejects onboarding token on /api/rentals with 401");
        assert(protectRejectOnboarding.data.message.includes("Onboarding tokens cannot access standard routes"),
            "protect returns explicit rejection message for onboarding token");

        // protect MUST accept normal session token
        const validSessionToken = generateToken(completedStudent);
        const protectAcceptSession = await apiReq(
            "GET",
            "/api/rentals",
            null,
            { Authorization: `Bearer ${validSessionToken}` }
        );
        assert(protectAcceptSession.status === 200, "protect accepts session token with 200 OK");

        // ==========================================
        // TEST 4: protectOnboarding Dedicated Middleware
        // ==========================================
        console.log("\n--- TEST 4: Dedicated protectOnboarding Middleware ---");
        // 1. Session token must be rejected on onboarding routes
        const sessionOnOnboarding = await apiReq(
            "POST",
            "/api/test-onboarding",
            {},
            { Authorization: `Bearer ${validSessionToken}` }
        );
        assert(sessionOnOnboarding.status === 401 && sessionOnOnboarding.data.message.includes("Onboarding token required"),
            "protectOnboarding rejects session token with 401 (requires purpose: 'onboarding')");

        // 2. Already completed student rejected with 403
        const completedStudentOnboardingToken = generateOnboardingToken(completedStudent);
        const completedOnOnboarding = await apiReq(
            "POST",
            "/api/test-onboarding",
            {},
            { Authorization: `Bearer ${completedStudentOnboardingToken}` }
        );
        assert(completedOnOnboarding.status === 403 && completedOnOnboarding.data.message.includes("already been completed"),
            "protectOnboarding rejects already-completed student with 403");

        // 3. Suspended student rejected with 401
        const suspendedOnboardingToken = generateOnboardingToken(suspendedStudent);
        const suspendedOnOnboarding = await apiReq(
            "POST",
            "/api/test-onboarding",
            {},
            { Authorization: `Bearer ${suspendedOnboardingToken}` }
        );
        assert(suspendedOnOnboarding.status === 401 && suspendedOnOnboarding.data.message.includes("suspended"),
            "protectOnboarding rejects suspended student with 401");

        // 4. Incomplete active student accepted with 200
        const incompleteOnOnboarding = await apiReq(
            "POST",
            "/api/test-onboarding",
            {},
            { Authorization: `Bearer ${onboardingToken}` }
        );
        assert(incompleteOnOnboarding.status === 200, "protectOnboarding accepts incomplete active student with 200 OK");

        // ==========================================
        // TEST 5: studentLogin Returns Onboarding Token for Incomplete Accounts
        // ==========================================
        console.log("\n--- TEST 5: studentLogin Returns Onboarding Token ---");
        const loginRes = await apiReq("POST", "/api/auth/student/login", {
            email: "incomplete.student@univ.edu",
            password: "StudentPass@2026",
        });

        assert(loginRes.status === 200, "studentLogin returns 200");
        assert(loginRes.data.needsOnboarding === true, "studentLogin flags needsOnboarding: true");
        const returnedToken = loginRes.data.data.token;
        const decodedReturned = jwt.verify(returnedToken, process.env.JWT_SECRET);
        assert(decodedReturned.purpose === "onboarding", "Token issued by studentLogin has purpose: 'onboarding'");
        assert((decodedReturned.exp - decodedReturned.iat) / 60 === 30, "Token issued has 30-minute expiry");

        // ==========================================
        // TEST 6: Legitimate register-step2 with Valid Onboarding Token Succeeds
        // ==========================================
        console.log("\n--- TEST 6: Legitimate register-step2 with Token Succeeds ---");
        const legitimateStep2 = await apiReq(
            "POST",
            "/api/auth/register-step2",
            {
                preferredName: "Alice Reader",
                bio: "Avid reader of mystery novels",
                quizAnswers: { 0: ["a"], 1: ["c"], 2: ["a"], 3: ["b"], 4: ["a"], 5: ["d"] },
            },
            { Authorization: `Bearer ${onboardingToken}` }
        );
        assert(legitimateStep2.status === 200, "register-step2 with valid onboarding token succeeds with 200 OK");
        assert(legitimateStep2.data.success === true, "Response reports success");

        // Verify that after completion, user has registrationCompleted: true and a session token
        const finalSessionToken = legitimateStep2.data.data?.token || legitimateStep2.data.token;
        assert(typeof finalSessionToken === "string", "Final session token string returned");
        const finalDecoded = jwt.verify(finalSessionToken, process.env.JWT_SECRET);
        assert(finalDecoded.purpose === "session", "Final token issued on completion is a full session token");

        const updatedStudent = await User.findById(incompleteStudent._id);
        assert(updatedStudent.registrationCompleted === true, "User registrationCompleted is now true in database");

    } finally {
        if (server) server.close();
        if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log("\n====================================================");
    console.log(`STAGE 3 PART A RESULTS: ${passed} passed, ${failed} failed`);
    console.log("====================================================\n");

    if (failed > 0) {
        process.exit(1);
    }
}

runStage3PartATests().catch((err) => {
    console.error("Test error:", err);
    process.exit(1);
});
