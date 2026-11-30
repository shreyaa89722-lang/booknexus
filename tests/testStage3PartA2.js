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
process.env.JWT_SECRET = "test-jwt-secret-very-long-at-least-32-chars-for-testing-stage3-parta2";
process.env.NODE_ENV = "test";

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const jwt = require("jsonwebtoken");

const emailEventService = require("../backend/services/emailEventService");
emailEventService.onUserRegistered = async () => {};
emailEventService.onUserLogin = async () => {};

const User = require("../backend/models/user");
const CollegeStudent = require("../backend/models/collegeStudent");
const authRoutes = require("../backend/routes/authroutes");
const { protect, protectOnboarding, protectGoogleOnboarding } = require("../backend/middleware/authMiddleware");
const { generateToken, generateOnboardingToken } = require("../backend/utils/generateToken");
const { signGoogleOnboardingToken, verifyGoogleOnboardingToken } = require("../backend/utils/onboardingToken");

async function runStage3PartA2Tests() {
    console.log("====================================================");
    console.log("STAGE 3 PART A.2: Onboarding & Google Token Isolation Tests");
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

        // Dummy protected route to test protect middleware & query string bypass
        app.get("/api/rentals", protect, (req, res) => {
            res.json({ success: true, message: "Welcome to rentals list" });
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

        // --- Seed In-Memory Accounts ---
        console.log("\n--- Seeding In-Memory Accounts ---");
        const incompleteStudent = await User.create({
            name: "Rahul Verma",
            email: "rahul.verma@univ.edu",
            usn: "CS2026-001",
            dob: "2003-05-15",
            role: "student",
            password: "StudentPass@2026",
            accountStatus: "active",
            tokenVersion: 0,
            registrationCompleted: false,
            onboardingStep: "quiz",
            branch: "Computer Science",
            college: "Engineering College",
            semester: "6",
        });

        const completedStudent = await User.create({
            name: "Pooja Hegde",
            email: "pooja.hegde@univ.edu",
            usn: "CS2026-002",
            dob: "2003-08-20",
            role: "student",
            password: "StudentPass@2026",
            accountStatus: "active",
            tokenVersion: 0,
            registrationCompleted: true,
            onboardingStep: "completed",
        });

        const suspendedStudent = await User.create({
            name: "Suspended User",
            email: "suspended.student@univ.edu",
            usn: "CS2026-003",
            role: "student",
            password: "StudentPass@2026",
            accountStatus: "suspended",
            tokenVersion: 0,
            registrationCompleted: false,
            onboardingStep: "quiz",
        });

        // Seed a roster student who has NO User document yet
        await CollegeStudent.create({
            name: "Ananya Sharma",
            email: "ananya.sharma@univ.edu",
            usn: "CS2026-099",
            dob: "2003-09-12",
            branch: "Information Science",
            college: "Engineering College",
            semester: "6",
            mobile: "+91 9876543210",
            active: true,
        });

        console.log("Seeded test users and college roster entry.");

        // ==========================================
        // TEST 1: register-step2 Takeover Fix & No Fallback
        // ==========================================
        console.log("\n--- TEST 1: register-step2 Takeover Fixed & No Manual Fallback ---");
        const takeoverAttempt = await apiReq("POST", "/api/auth/register-step2", {
            email: "rahul.verma@univ.edu",
            preferredName: "Hacker",
            bio: "Hijacked",
            quizAnswers: { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["d"], 4: ["a"], 5: ["b"] },
        });
        assert(takeoverAttempt.status === 401, "Unauthenticated request without token rejected with 401");
        assert(takeoverAttempt.data.message.includes("onboarding token"), "Error message demands onboarding token");

        const unhijacked = await User.findById(incompleteStudent._id);
        assert(unhijacked.registrationCompleted === false, "Target student account remains incomplete");

        // ==========================================
        // TEST 2: Query-String Bypass Neutralized on protect
        // ==========================================
        console.log("\n--- TEST 2: Query-String Bypass Neutralized on protect ---");
        const incompleteSessionToken = jwt.sign(
            { id: String(incompleteStudent._id), role: "student", tokenVersion: 0, purpose: "session" },
            process.env.JWT_SECRET,
            { expiresIn: "7d" }
        );

        const queryBypassAttempt = await apiReq(
            "GET",
            "/api/rentals?bypass=/api/auth/me",
            null,
            { Authorization: `Bearer ${incompleteSessionToken}` }
        );
        assert(queryBypassAttempt.status === 403, "Query parameter '?bypass=/api/auth/me' is rejected with 403");

        const legitMe = await apiReq(
            "GET",
            "/api/auth/me",
            null,
            { Authorization: `Bearer ${incompleteSessionToken}` }
        );
        assert(legitMe.status === 200, "Exact allowlisted route /api/auth/me returns 200 OK");

        // ==========================================
        // TEST 3: generateOnboardingToken Expiry Math & Purpose
        // ==========================================
        console.log("\n--- TEST 3: generateOnboardingToken Expiry Math & Purpose ---");
        const userOnboardingToken = generateOnboardingToken(incompleteStudent);
        const decodedUserToken = jwt.verify(userOnboardingToken, process.env.JWT_SECRET);

        assert(decodedUserToken.purpose === "onboarding", "Token has purpose: 'onboarding'");
        assert(decodedUserToken.id === String(incompleteStudent._id), "Token has id matching user._id");
        // Check exact numeric difference between decoded exp and iat
        const durationSeconds = decodedUserToken.exp - decodedUserToken.iat;
        assert(durationSeconds === 1800, `Decoded exp minus iat is exactly 1800 seconds (30m) (actual: ${durationSeconds}s)`);

        // protect strictly rejects purpose: "onboarding"
        const protectRejection = await apiReq(
            "GET",
            "/api/rentals",
            null,
            { Authorization: `Bearer ${userOnboardingToken}` }
        );
        assert(protectRejection.status === 401, "protect rejects onboarding token on /api/rentals with 401");

        // ==========================================
        // TEST 4: GET /api/auth/onboarding/status
        // ==========================================
        console.log("\n--- TEST 4: GET /api/auth/onboarding/status ---");
        const statusRes = await apiReq(
            "GET",
            "/api/auth/onboarding/status",
            null,
            { Authorization: `Bearer ${userOnboardingToken}` }
        );
        assert(statusRes.status === 200, "GET /api/auth/onboarding/status returns 200 with valid onboarding token");
        assert(statusRes.data.success === true, "Response reports success: true");
        assert(statusRes.data.data.onboardingStep === "quiz", "Returns onboardingStep: 'quiz'");
        assert(statusRes.data.data.email === "rahul.verma@univ.edu", "Returns prefilled email");
        assert(statusRes.data.data.usn === "CS2026-001", "Returns prefilled USN");
        assert(statusRes.data.data.dob === "2003-05-15", "Returns prefilled DOB");
        assert(statusRes.data.data.password === undefined, "Does NOT expose password");
        assert(statusRes.data.data.tokenVersion === undefined, "Does NOT expose tokenVersion");

        // Reject status check with normal session token
        const completedSessionToken = generateToken(completedStudent);
        const statusWithSessionToken = await apiReq(
            "GET",
            "/api/auth/onboarding/status",
            null,
            { Authorization: `Bearer ${completedSessionToken}` }
        );
        assert(statusWithSessionToken.status === 401, "GET /api/auth/onboarding/status rejects session token with 401");

        // Reject status check without token
        const statusWithoutToken = await apiReq("GET", "/api/auth/onboarding/status");
        assert(statusWithoutToken.status === 401, "GET /api/auth/onboarding/status rejects missing token with 401");

        // ==========================================
        // TEST 5: Token Validation Failures (Expired, Version Mismatch)
        // ==========================================
        console.log("\n--- TEST 5: Token Validation Failures (Expired, Version Mismatch) ---");
        // 1. Expired onboarding token
        const expiredOnboardingToken = jwt.sign(
            {
                id: String(incompleteStudent._id),
                role: "student",
                purpose: "onboarding",
                email: incompleteStudent.email,
                tokenVersion: 0,
            },
            process.env.JWT_SECRET,
            { expiresIn: "-1s" }
        );
        const expiredCheck = await apiReq(
            "GET",
            "/api/auth/onboarding/status",
            null,
            { Authorization: `Bearer ${expiredOnboardingToken}` }
        );
        assert(expiredCheck.status === 401, "Expired onboarding token is rejected with 401");

        // 2. TokenVersion mismatch on onboarding token
        const wrongVersionToken = jwt.sign(
            {
                id: String(incompleteStudent._id),
                role: "student",
                purpose: "onboarding",
                email: incompleteStudent.email,
                tokenVersion: 99, // user has version 0
            },
            process.env.JWT_SECRET,
            { expiresIn: "30m" }
        );
        const wrongVersionCheck = await apiReq(
            "GET",
            "/api/auth/onboarding/status",
            null,
            { Authorization: `Bearer ${wrongVersionToken}` }
        );
        assert(wrongVersionCheck.status === 401, "Onboarding token with wrong tokenVersion is rejected with 401");
        assert(wrongVersionCheck.data.message.includes("Session expired"), "Error message notes session expired");

        // 3. Suspended student onboarding token rejected
        const suspendedUserToken = generateOnboardingToken(suspendedStudent);
        const suspendedCheck = await apiReq(
            "GET",
            "/api/auth/onboarding/status",
            null,
            { Authorization: `Bearer ${suspendedUserToken}` }
        );
        assert(suspendedCheck.status === 401 && suspendedCheck.data.message.includes("suspended"),
            "Suspended student onboarding token rejected with 401");

        // ==========================================
        // TEST 6: Completing Step 2 & Replay Protection
        // ==========================================
        console.log("\n--- TEST 6: Completing Step 2 & Replay Protection ---");
        const step2Success = await apiReq(
            "POST",
            "/api/auth/register-step2",
            {
                preferredName: "Rahul",
                bio: "Passionate about algorithms and databases",
                quizAnswers: { 0: ["a"], 1: ["c"], 2: ["a"], 3: ["b"], 4: ["a"], 5: ["d"] },
            },
            { Authorization: `Bearer ${userOnboardingToken}` }
        );
        assert(step2Success.status === 200, "POST /api/auth/register-step2 succeeds with 200 OK");
        assert(step2Success.data.success === true, "Response reports success: true");
        const returnedFinalToken = step2Success.data.data?.token || step2Success.data.token;
        const decodedFinal = jwt.verify(returnedFinalToken, process.env.JWT_SECRET);
        assert(decodedFinal.purpose === "session", "Token returned upon registration completion is full session token");

        const updatedStudent = await User.findById(incompleteStudent._id);
        assert(updatedStudent.registrationCompleted === true, "User registrationCompleted is now true in database");

        // Replay attempt with the EXACT SAME onboarding token on register-step2
        const replayStep2 = await apiReq(
            "POST",
            "/api/auth/register-step2",
            {
                preferredName: "Replay Attempt",
                bio: "Replaying old token",
                quizAnswers: { 0: ["a"], 1: ["c"], 2: ["a"], 3: ["b"], 4: ["a"], 5: ["d"] },
            },
            { Authorization: `Bearer ${userOnboardingToken}` }
        );
        assert(replayStep2.status === 403, "Replay of onboarding token on register-step2 rejected with 403");
        assert(replayStep2.data.message.includes("already been completed"),
            "Replay error confirms onboarding already completed");

        // Replay attempt with same token on /api/auth/onboarding/status
        const replayStatus = await apiReq(
            "GET",
            "/api/auth/onboarding/status",
            null,
            { Authorization: `Bearer ${userOnboardingToken}` }
        );
        assert(replayStatus.status === 403, "Replay of onboarding token on /onboarding/status rejected with 403");

        // ==========================================
        // TEST 7: Cross-Token Isolation (Google vs User-bound vs Session)
        // ==========================================
        console.log("\n--- TEST 7: Cross-Token Isolation ---");
        const googleOnboardingToken = signGoogleOnboardingToken({
            email: "ananya.sharma@univ.edu",
            googleId: "google-sub-123456",
            name: "Ananya Sharma",
        });
        const decodedGoogleToken = jwt.verify(googleOnboardingToken, process.env.JWT_SECRET);
        assert(decodedGoogleToken.purpose === "google_onboarding", "Google token has purpose: 'google_onboarding'");
        assert(decodedGoogleToken.id === undefined, "Google pre-account token has NO id field");

        // 1. google_onboarding token on /api/auth/register-step2 (must be 401)
        const googleOnStep2 = await apiReq(
            "POST",
            "/api/auth/register-step2",
            {
                preferredName: "Ananya",
                bio: "Trying cross-token submission",
                quizAnswers: { 0: ["a"], 1: ["c"], 2: ["a"], 3: ["b"], 4: ["a"], 5: ["d"] },
            },
            { Authorization: `Bearer ${googleOnboardingToken}` }
        );
        assert(googleOnStep2.status === 401, "google_onboarding token on /register-step2 rejected with 401");
        assert(googleOnStep2.data.message.includes("Onboarding token required"),
            "Error confirms user-bound onboarding token is required, not google_onboarding");

        // 2. google_onboarding token on /api/auth/onboarding/status (must be 401)
        const googleOnStatus = await apiReq(
            "GET",
            "/api/auth/onboarding/status",
            null,
            { Authorization: `Bearer ${googleOnboardingToken}` }
        );
        assert(googleOnStatus.status === 401, "google_onboarding token on /onboarding/status rejected with 401");

        // 3. Normal session token on /complete-onboarding (must be 401)
        const sessionOnComplete = await apiReq(
            "POST",
            "/api/auth/complete-onboarding",
            {
                name: "Pooja Hegde",
                usn: "CS2026-002",
                dob: "2003-08-20",
                preferredName: "Pooja",
                bio: "Bio",
                quizAnswers: { 0: ["a"], 1: ["c"], 2: ["a"], 3: ["b"], 4: ["a"], 5: ["d"] },
            },
            { Authorization: `Bearer ${completedSessionToken}` }
        );
        assert(sessionOnComplete.status === 401, "/complete-onboarding with normal session token rejected with 401");
        assert(sessionOnComplete.data.message.includes("Google onboarding token required"),
            "Error confirms Google onboarding token required");

        // 4. User-bound onboarding token on /complete-onboarding (must be 401)
        const userBoundOnComplete = await apiReq(
            "POST",
            "/api/auth/complete-onboarding",
            {
                name: "Rahul Verma",
                usn: "CS2026-001",
                dob: "2003-05-15",
                preferredName: "Rahul",
                bio: "Bio",
                quizAnswers: { 0: ["a"], 1: ["c"], 2: ["a"], 3: ["b"], 4: ["a"], 5: ["d"] },
            },
            { Authorization: `Bearer ${userOnboardingToken}` }
        );
        assert(userBoundOnComplete.status === 401, "/complete-onboarding with user-bound token rejected with 401");

        // ==========================================
        // TEST 8: Regression Test for Google Pre-Account Onboarding
        // ==========================================
        console.log("\n--- TEST 8: Regression Test for Google Pre-Account Onboarding ---");
        // Verify Ananya Sharma does NOT exist in User collection yet
        const preCheckUser = await User.findOne({ email: "ananya.sharma@univ.edu" });
        assert(preCheckUser === null, "Pre-condition verified: Student has NO User document in MongoDB");

        // Student completes Google onboarding via /api/auth/complete-onboarding
        const completeGoogleOnboardingRes = await apiReq(
            "POST",
            "/api/auth/complete-onboarding",
            {
                name: "Ananya Sharma",
                usn: "CS2026-099",
                dob: "2003-09-12",
                preferredName: "Ananya",
                bio: "Avid reader and researcher in AI and libraries",
                quizAnswers: { 0: ["a"], 1: ["c"], 2: ["a"], 3: ["b"], 4: ["a"], 5: ["d"] },
            },
            { Authorization: `Bearer ${googleOnboardingToken}` }
        );

        assert(completeGoogleOnboardingRes.status === 200, "POST /complete-onboarding succeeds with 200 OK for roster student");
        assert(completeGoogleOnboardingRes.data.success === true, "Response reports success: true");

        // Verify account creation in MongoDB
        const createdGoogleUser = await User.findOne({ email: "ananya.sharma@univ.edu" });
        assert(createdGoogleUser !== null, "Student User document was successfully created in MongoDB");
        assert(createdGoogleUser.role === "student", "User role is 'student'");
        assert(createdGoogleUser.usn === "CS2026-099", "User USN matches roster record");
        assert(createdGoogleUser.dob === "2003-09-12", "User DOB matches roster record");
        assert(createdGoogleUser.registrationCompleted === true, "User registrationCompleted is true");
        assert(createdGoogleUser.quizCompleted === true, "User quizCompleted is true");
        assert(createdGoogleUser.googleId === "google-sub-123456", "Google ID linked correctly");

        // Verify session token issued
        const googleSessionToken = completeGoogleOnboardingRes.data.data?.token;
        assert(typeof googleSessionToken === "string", "Valid session token string returned");
        const decodedGoogleSession = jwt.verify(googleSessionToken, process.env.JWT_SECRET);
        assert(decodedGoogleSession.purpose === "session", "Token issued by /complete-onboarding is full session token");
        assert(decodedGoogleSession.id === String(createdGoogleUser._id), "Session token encodes new user ID");

    } finally {
        if (server) server.close();
        if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log("\n====================================================");
    console.log(`STAGE 3 PART A.2 RESULTS: ${passed} passed, ${failed} failed`);
    console.log("====================================================\n");

    if (failed > 0) {
        process.exit(1);
    }
}

runStage3PartA2Tests().catch((err) => {
    console.error("Test error:", err);
    process.exit(1);
});