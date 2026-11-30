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
process.env.JWT_SECRET = "test-jwt-secret-very-long-at-least-32-chars-for-testing-stage3-partb";
process.env.NODE_ENV = "test";

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

// Silence background email dispatches in test environment
const emailEventService = require("../backend/services/emailEventService");
emailEventService.onUserRegistered = async () => {};
emailEventService.onUserLogin = async () => {};
const emailService = require("../backend/services/emailService");
emailService.sendRawEmail = async () => ({ success: true });

const User = require("../backend/models/user");
const CollegeStudent = require("../backend/models/collegeStudent");
const OneTimeCode = require("../backend/models/OneTimeCode");
const OtpRateLimit = require("../backend/models/OtpRateLimit");
const authRoutes = require("../backend/routes/authroutes");
const { protect, protectOnboarding, protectGoogleOnboarding } = require("../backend/middleware/authMiddleware");
const { generateToken, generateOnboardingToken } = require("../backend/utils/generateToken");
const { signGoogleOnboardingToken } = require("../backend/utils/onboardingToken");

async function runStage3PartBTests() {
    console.log("====================================================");
    console.log("STAGE 3 PART B: Registration Hardening & Roster Claims");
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

        // --- Seed Initial Test Data ---
        console.log("\n--- Seeding In-Memory Accounts & Roster Records ---");
        // 1. Existing registered student
        const existingStudent = await User.create({
            name: "Kavya Murthy",
            email: "kavya.murthy@univ.edu",
            usn: "CS2026-050",
            dob: "2003-01-15",
            password: "StudentPass@2026",
            role: "student",
            registrationCompleted: true,
            onboardingStep: "completed",
        });

        // 2. Roster record for Kavya (already claimed)
        await CollegeStudent.create({
            name: "Kavya Murthy",
            email: "kavya.murthy@univ.edu",
            usn: "CS2026-050",
            dob: "2003-01-15",
            branch: "Computer Science",
            college: "Engineering College",
            semester: "6",
            active: true,
            claimedBy: existingStudent._id,
            claimedAt: new Date(),
        });

        // 3. Eligible unclaimed roster student for OTP registration
        const rosterStudent1 = await CollegeStudent.create({
            name: "Harish Kumar",
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
            dob: "2003-04-20",
            branch: "Mechanical Engineering",
            college: "Engineering College",
            semester: "6",
            active: true,
            claimedBy: null,
        });

        // 4. Eligible unclaimed roster student for Google onboarding
        const rosterStudentGoogle = await CollegeStudent.create({
            name: "Sneha Reddy",
            email: "sneha.reddy@univ.edu",
            usn: "CS2026-052",
            dob: "2003-07-10",
            branch: "Civil Engineering",
            college: "Engineering College",
            semester: "6",
            active: true,
            claimedBy: null,
        });

        console.log("Seeded test accounts and roster records.");

        // ==========================================
        // TEST 1: POST /api/auth/student/check-email
        // ==========================================
        console.log("\n--- TEST 1: check-email Route & Privacy Masking ---");
        // Existing user check
        const checkExisting = await apiReq("POST", "/api/auth/student/check-email", {
            email: "kavya.murthy@univ.edu",
        });
        assert(checkExisting.status === 200, "check-email returns 200 for existing user");
        assert(checkExisting.data.status === "existing", "Status is 'existing'");
        assert(checkExisting.data.maskedEmail.startsWith("k") && checkExisting.data.maskedEmail.endsWith("@univ.edu"), "Email is masked");
        assert(checkExisting.data.maskedUsn.startsWith("CS2") && checkExisting.data.maskedUsn.endsWith("050"), "USN is masked");
        assert(!checkExisting.data.data, "Does not expose plain user document");

        // New eligible roster student check
        const checkEligible = await apiReq("POST", "/api/auth/student/check-email", {
            email: "harish.kumar@univ.edu",
        });
        assert(checkEligible.status === 200, "check-email returns 200 for eligible roster student");
        assert(checkEligible.data.status === "new_eligible", "Status is 'new_eligible'");
        assert(checkEligible.data.maskedUsn.startsWith("CS2"), "Masked USN is returned");

        // Ineligible / unknown student check
        const checkIneligible = await apiReq("POST", "/api/auth/student/check-email", {
            email: "unknown.outsider@gmail.com",
        });
        assert(checkIneligible.status === 200, "check-email returns 200 for outsider");
        assert(checkIneligible.data.status === "not_eligible", "Status is 'not_eligible'");

        // ==========================================
        // TEST 2: POST /api/auth/student/register/start
        // ==========================================
        console.log("\n--- TEST 2: student/register/start OTP Dispatch & Rate Limiting ---");
        // 1. Unknown student returns generic message (no information leak)
        const startUnknown = await apiReq("POST", "/api/auth/student/register/start", {
            email: "unknown.student@univ.edu",
            usn: "CS2026-999",
        });
        assert(startUnknown.status === 200, "Start with unknown roster details returns 200 OK (no leak)");
        assert(startUnknown.data.message === "If the submitted email and USN match college records, a verification code has been sent.",
            "Generic message returned for unknown student");

        // 2. Already registered email returns generic message (no information leak)
        const startExisting = await apiReq("POST", "/api/auth/student/register/start", {
            email: "kavya.murthy@univ.edu",
            usn: "CS2026-050",
        });
        assert(startExisting.status === 200, "Start with existing student email returns 200 OK (no leak)");
        assert(startExisting.data.message === "If the submitted email and USN match college records, a verification code has been sent.",
            "Generic message returned for existing student");

        // 3. Legitimate eligible student succeeds
        const startLegit = await apiReq("POST", "/api/auth/student/register/start", {
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
        });
        assert(startLegit.status === 200, "Start with eligible roster student succeeds with 200 OK");
        assert(startLegit.data.success === true, "Response reports success");

        // Verify OneTimeCode created in database
        const createdOtc = await OneTimeCode.findOne({ email: "harish.kumar@univ.edu", purpose: "register" });
        assert(createdOtc !== null, "OneTimeCode record created in MongoDB");
        assert(createdOtc.attempts === 0, "Initial attempts count is 0");
        assert(createdOtc.usedAt === null, "usedAt is initially null");

        // 4. Cooldown check: requesting immediately (<60s) triggers 429
        const startCooldown = await apiReq("POST", "/api/auth/student/register/start", {
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
        });
        assert(startCooldown.status === 429, "Immediate repeat request triggers 429 cooldown");
        assert(typeof startCooldown.data.message === "string" && startCooldown.data.message.length > 0, "Cooldown error message returned");

        // 5. Hourly limit check: simulate 5 requests, 6th triggers 429
        await OtpRateLimit.updateOne(
            { email: "harish.kumar@univ.edu", purpose: "register" },
            { $set: { sendCount: 5, lastSentAt: new Date(Date.now() - 70 * 1000) } } // bypass cooldown
        );
        const startHourlyExceeded = await apiReq("POST", "/api/auth/student/register/start", {
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
        });
        assert(startHourlyExceeded.status === 429, "Hourly limit (5 requests) triggers 429 Too Many Requests");

        // 6. Two simultaneous start calls produce AT MOST ONE email
        let emailSendCalls = 0;
        const origSendRaw = emailService.sendRawEmail;
        emailService.sendRawEmail = async () => {
            emailSendCalls++;
            return { success: true };
        };

        await CollegeStudent.create({
            name: "Pooja Sharma",
            email: "pooja.sharma@univ.edu",
            usn: "CS2026-099",
            dob: "2003-08-14",
            active: true,
        });

        const [startRace1, startRace2] = await Promise.all([
            apiReq("POST", "/api/auth/student/register/start", {
                email: "pooja.sharma@univ.edu",
                usn: "CS2026-099",
            }),
            apiReq("POST", "/api/auth/student/register/start", {
                email: "pooja.sharma@univ.edu",
                usn: "CS2026-099",
            }),
        ]);

        const startStatuses = [startRace1.status, startRace2.status].sort();
        assert(startStatuses[0] === 200 && startStatuses[1] === 429,
            `Two simultaneous start calls: one succeeded (200) and one rate-limited (429) [Got ${startStatuses[0]}, ${startStatuses[1]}]`);
        assert(emailSendCalls <= 1, `At most one email dispatched during simultaneous start calls [Got ${emailSendCalls}]`);
        emailService.sendRawEmail = origSendRaw;

        // ==========================================
        // TEST 3: POST /api/auth/student/register/verify
        // ==========================================
        console.log("\n--- TEST 3: student/register/verify Identity Check & OTP Verification ---");
        // Seed known OTP code for harish.kumar@univ.edu
        const testCode = "482910";
        const testCodeHash = crypto.createHash("sha256").update(testCode).digest("hex");
        await OneTimeCode.deleteMany({ email: "harish.kumar@univ.edu" });
        await OneTimeCode.create({
            purpose: "register",
            email: "harish.kumar@univ.edu",
            codeHash: testCodeHash,
            meta: { usn: "CS2026-051" },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
            usedAt: null,
        });

        // 1. Wrong code rejected and increments attempts
        const verifyWrongCode = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
            name: "Harish Kumar",
            dob: "2003-04-20",
            password: "StrongStudentPassword123!",
            code: "000000",
        });
        assert(verifyWrongCode.status === 400, "Wrong code fails with 400");
        const otcAfterFail = await OneTimeCode.findOne({ email: "harish.kumar@univ.edu", purpose: "register" });
        assert(otcAfterFail.attempts === 1, "Failed attempt incremented attempts to 1");

        // 2. Lockout after 5 attempts
        await OtpRateLimit.updateOne({ email: "harish.kumar@univ.edu", purpose: "register" }, { $set: { isLocked: true } });
        const verifyLocked = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
            name: "Harish Kumar",
            dob: "2003-04-20",
            password: "StrongStudentPassword123!",
            code: testCode,
        });
        assert(verifyLocked.status === 429 && verifyLocked.data.message.includes("locked"), "Code locked after 5 attempts rejected");

        // Clear lock and reset code for subsequent tests
        await OtpRateLimit.updateOne({ email: "harish.kumar@univ.edu", purpose: "register" }, { $set: { isLocked: false, failedAttempts: 0 } });
        await OneTimeCode.updateOne({ _id: otcAfterFail._id }, { $set: { attempts: 0, meta: { usn: "CS2026-051" } } });

        // 3. Reset code and test name/DOB mismatch
        const verifyWrongName = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
            name: "Wrong Person Name",
            dob: "2003-04-20",
            password: "StrongStudentPassword123!",
            code: testCode,
        });
        assert(verifyWrongName.status === 400 && verifyWrongName.data.message.includes("does not match"),
            "Name mismatch rejected with 400");

        // Reset code usedAt status
        await OneTimeCode.updateOne({ email: "harish.kumar@univ.edu" }, { $set: { usedAt: null, attempts: 0, meta: { usn: "CS2026-051" } } });
        await OtpRateLimit.updateOne({ email: "harish.kumar@univ.edu", purpose: "register" }, { $set: { isLocked: false, failedAttempts: 0 } });

        // 4. Valid verify succeeds: atomic claim & returns ONLY onboarding token
        const verifySuccess = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
            name: "Harish Kumar",
            dob: "2003-04-20",
            password: "StrongStudentPassword123!",
            code: testCode,
        });
        assert(verifySuccess.status === 201, "Valid register/verify returns 201 Created");
        const returnedOnboardingToken = verifySuccess.data.data?.token;
        assert(Boolean(returnedOnboardingToken), "Onboarding token returned in response data");
        const decodedToken = jwt.verify(returnedOnboardingToken, process.env.JWT_SECRET);
        assert(decodedToken.purpose === "onboarding", "Token purpose is strictly 'onboarding'");
        assert(verifySuccess.data.data.password === undefined, "Does not return password");

        // Verify atomic roster claim in MongoDB
        const updatedRoster = await CollegeStudent.findOne({ email: "harish.kumar@univ.edu" });
        assert(updatedRoster.claimedBy !== null, "Roster record claimedBy is now set");
        assert(String(updatedRoster.claimedBy) === String(decodedToken.id), "Roster record claimedBy matches created User _id");
        assert(updatedRoster.claimedAt !== null, "Roster record claimedAt timestamp is set");

        // 5. Code replay test: reusing the same OTP code fails
        const verifyReplay = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "harish.kumar@univ.edu",
            usn: "CS2026-051",
            name: "Harish Kumar",
            dob: "2003-04-20",
            password: "StrongStudentPassword123!",
            code: testCode,
        });
        assert(verifyReplay.status === 400, "Replaying used OTP code is rejected with 400");

        // 6. Attempt lock survives an OTP resend
        await CollegeStudent.create({
            name: "Vikram Sen",
            email: "vikram.sen@univ.edu",
            usn: "CS2026-077",
            dob: "2003-09-12",
            active: true,
        });
        await OtpRateLimit.create({
            email: "vikram.sen@univ.edu",
            purpose: "register",
            sendCount: 1,
            failedAttempts: 5,
            isLocked: true,
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        });
        const vikramCode = "654321";
        await OneTimeCode.create({
            email: "vikram.sen@univ.edu",
            purpose: "register",
            codeHash: crypto.createHash("sha256").update(vikramCode).digest("hex"),
            meta: { usn: "CS2026-077" },
            attempts: 0, // Even if a new code has 0 attempts
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });

        // Even with a freshly minted OTP code, verify refuses locked email (429)
        const vikramVerifyLocked = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "vikram.sen@univ.edu",
            usn: "CS2026-077",
            name: "Vikram Sen",
            dob: "2003-09-12",
            password: "StudentPass@2026",
            code: vikramCode,
        });
        assert(vikramVerifyLocked.status === 429, "Verify on locked email returns 429 even after resend");
        assert(vikramVerifyLocked.data.message.includes("locked for this email"), "Lock error message returned");

        // Start call also rejects locked email
        const vikramStartLocked = await apiReq("POST", "/api/auth/student/register/start", {
            email: "vikram.sen@univ.edu",
            usn: "CS2026-077",
        });
        assert(vikramStartLocked.status === 429, "Start on locked email returns 429");

        // 7. Mistyped name does NOT burn the code
        await CollegeStudent.create({
            name: "Ananya Iyer",
            email: "ananya.iyer@univ.edu",
            usn: "CS2026-080",
            dob: "2003-12-05",
            active: true,
        });
        const ananyaCode = "123987";
        await OneTimeCode.create({
            email: "ananya.iyer@univ.edu",
            purpose: "register",
            codeHash: crypto.createHash("sha256").update(ananyaCode).digest("hex"),
            meta: { usn: "CS2026-080" },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
            usedAt: null,
        });

        // Submits with correct OTP but mistyped name
        const ananyaMistyped = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "ananya.iyer@univ.edu",
            usn: "CS2026-080",
            name: "Ananya Typo Iyer",
            dob: "2003-12-05",
            password: "StrongStudentPassword123!",
            code: ananyaCode,
        });
        assert(ananyaMistyped.status === 400, "Mistyped name returns 400");
        const ananyaCodeCheck = await OneTimeCode.findOne({ email: "ananya.iyer@univ.edu", purpose: "register" });
        assert(ananyaCodeCheck.usedAt === null, "Code is NOT burned (usedAt remains null)");
        assert(ananyaCodeCheck.attempts === 0, "Attempts count NOT incremented on validation error");

        // Submits corrected name with SAME code -> succeeds!
        const ananyaCorrected = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "ananya.iyer@univ.edu",
            usn: "CS2026-080",
            name: "Ananya Iyer",
            dob: "2003-12-05",
            password: "StrongStudentPassword123!",
            code: ananyaCode,
        });
        assert(ananyaCorrected.status === 201, "Corrected registration with same code succeeds with 201");
        const ananyaCodeUsed = await OneTimeCode.findOne({ email: "ananya.iyer@univ.edu", purpose: "register" });
        assert(ananyaCodeUsed.usedAt !== null, "Code is marked used only after successful registration");

        // 8. Completed registration older than 2 minutes CANNOT be reclaimed
        // Existing student Kavya Murthy was registered earlier (> 2 minutes simulated)
        await CollegeStudent.updateOne(
            { email: "kavya.murthy@univ.edu" },
            { $set: { claimedAt: new Date(Date.now() - 10 * 60 * 1000) } } // 10 minutes ago
        );
        const kavyaCode = "999888";
        await OneTimeCode.create({
            email: "kavya.murthy@univ.edu",
            purpose: "register",
            codeHash: crypto.createHash("sha256").update(kavyaCode).digest("hex"),
            meta: { usn: "CS2026-050" },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
            usedAt: null,
        });
        const kavyaReclaim = await apiReq("POST", "/api/auth/student/register/verify", {
            email: "kavya.murthy@univ.edu",
            usn: "CS2026-050",
            name: "Kavya Murthy",
            dob: "2003-01-15",
            password: "AnotherPassword123!",
            code: kavyaCode,
        });
        assert(kavyaReclaim.status === 409, "Completed registration older than 2 minutes CANNOT be reclaimed (returns 409)");
        assert(kavyaReclaim.data.message.includes("already registered"), "Reports already registered message");

        // ==========================================
        // TEST 4: Frontend Resume via status & Complete Step 2
        // ==========================================
        console.log("\n--- TEST 4: Frontend Resume via /onboarding/status & Step 2 ---");
        const statusRes = await apiReq(
            "GET",
            "/api/auth/onboarding/status",
            null,
            { Authorization: `Bearer ${returnedOnboardingToken}` }
        );
        assert(statusRes.status === 200, "Frontend resumes onboarding via /onboarding/status with 200 OK");
        assert(statusRes.data.data.email === "harish.kumar@univ.edu", "Status returns student email");
        assert(statusRes.data.data.branch === "Mechanical Engineering", "Status returns roster branch");

        // Finish step 2 (About You & Quiz)
        const step2Res = await apiReq(
            "POST",
            "/api/auth/register-step2",
            {
                preferredName: "Harish",
                bio: "Automotive engineering enthusiast",
                quizAnswers: { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["d"], 4: ["a"], 5: ["b"] },
            },
            { Authorization: `Bearer ${returnedOnboardingToken}` }
        );
        assert(step2Res.status === 200, "POST /register-step2 completes profile with 200 OK");
        const finalSessionToken = step2Res.data.data?.token || step2Res.data.token;
        const decodedFinalSession = jwt.verify(finalSessionToken, process.env.JWT_SECRET);
        assert(decodedFinalSession.purpose === "session", "Full session token returned upon step 2 completion");

        // ==========================================
        // TEST 5: Token Cross-Account Isolation
        // ==========================================
        console.log("\n--- TEST 5: Onboarding Token Cross-Account Isolation ---");
        // Create an incomplete student account B
        const studentB = await User.create({
            name: "Student B",
            email: "student.b@univ.edu",
            usn: "CS2026-088",
            password: "StudentPass@2026",
            role: "student",
            registrationCompleted: false,
            onboardingStep: "quiz",
        });
        const tokenB = generateOnboardingToken(studentB);

        // Attempt to complete registration for student B using token A (Harish's token)
        // Since step 2 takes identity strictly from req.user (bound to token A), it modifies A, not B
        const tokenAStep2ReplayOnB = await apiReq(
            "POST",
            "/api/auth/register-step2",
            {
                email: "student.b@univ.edu", // trying to hijack B by putting B's email in body
                preferredName: "Hijack",
                bio: "Attempted hijacking",
                quizAnswers: { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["d"], 4: ["a"], 5: ["b"] },
            },
            { Authorization: `Bearer ${returnedOnboardingToken}` } // Harish's already-completed token
        );
        assert(tokenAStep2ReplayOnB.status === 403, "Using token A rejected with 403 (Harish already completed)");

        // Student B remains unaffected and incomplete
        const freshB = await User.findById(studentB._id);
        assert(freshB.registrationCompleted === false, "Student B was not hijacked or modified");

        // ==========================================
        // TEST 6: Google Flow (/complete-onboarding) Atomic Claims & Body Immunity
        // ==========================================
        console.log("\n--- TEST 6: Google /complete-onboarding Atomic Claims & Body Immunity ---");
        const googleToken = signGoogleOnboardingToken({
            email: "sneha.reddy@univ.edu",
            googleId: "google-uid-sneha-123",
            name: "Sneha Reddy",
        });

        // 1. Request body sends different email & googleId -> Ignored!
        const googleCompleteWithFakeBody = await apiReq(
            "POST",
            "/api/auth/complete-onboarding",
            {
                email: "attacker@gmail.com", // malicious body email
                googleId: "attacker-google-id", // malicious body googleId
                name: "Sneha Reddy",
                usn: "CS2026-052",
                dob: "2003-07-10",
                preferredName: "Sneha",
                bio: "Structural engineering researcher",
                quizAnswers: { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["d"], 4: ["a"], 5: ["b"] },
            },
            { Authorization: `Bearer ${googleToken}` }
        );
        assert(googleCompleteWithFakeBody.status === 200, "Google /complete-onboarding succeeds with 200 OK");
        const createdSneha = await User.findOne({ email: "sneha.reddy@univ.edu" });
        assert(createdSneha !== null, "User was created with token's verified email (sneha.reddy@univ.edu)");
        assert(createdSneha.googleId === "google-uid-sneha-123", "User googleId taken from token, NOT body");
        const attackerUser = await User.findOne({ email: "attacker@gmail.com" });
        assert(attackerUser === null, "Body email 'attacker@gmail.com' was completely ignored");

        // 2. Roster record claimedBy set atomically
        const snehaRoster = await CollegeStudent.findOne({ email: "sneha.reddy@univ.edu" });
        assert(String(snehaRoster.claimedBy) === String(createdSneha._id), "Sneha's roster claimedBy set to her User _id");

        // 3. Repeat attempt with Google token for student who already has an account -> Refused (never overwrite)
        const googleRepeat = await apiReq(
            "POST",
            "/api/auth/complete-onboarding",
            {
                name: "Sneha Reddy",
                usn: "CS2026-052",
                dob: "2003-07-10",
                preferredName: "Sneha Changed",
                bio: "Overwriting bio",
                quizAnswers: { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["d"], 4: ["a"], 5: ["b"] },
            },
            { Authorization: `Bearer ${googleToken}` }
        );
        assert(googleRepeat.status === 409, "Google onboarding for existing account rejected with 409 (refuse, never overwrite)");
        const snehaRecheck = await User.findById(createdSneha._id);
        assert(snehaRecheck.preferredName === "Sneha", "Existing user record was NOT overwritten");

        // ==========================================
        // TEST 7: Simultaneous Google Registrations Race Condition
        // ==========================================
        console.log("\n--- TEST 7: Simultaneous Google Registrations Race Condition ---");
        // Seed another unclaimed roster student
        await CollegeStudent.create({
            name: "Rohan Das",
            email: "rohan.das@univ.edu",
            usn: "CS2026-053",
            dob: "2003-10-18",
            branch: "Computer Science",
            college: "Engineering College",
            semester: "6",
            active: true,
            claimedBy: null,
        });

        const rohanToken = signGoogleOnboardingToken({
            email: "rohan.das@univ.edu",
            googleId: "google-uid-rohan-555",
            name: "Rohan Das",
        });

        // Fire two simultaneous requests
        const [race1, race2] = await Promise.all([
            apiReq(
                "POST",
                "/api/auth/complete-onboarding",
                {
                    name: "Rohan Das",
                    usn: "CS2026-053",
                    dob: "2003-10-18",
                    preferredName: "Rohan 1",
                    bio: "Race thread 1",
                    quizAnswers: { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["d"], 4: ["a"], 5: ["b"] },
                },
                { Authorization: `Bearer ${rohanToken}` }
            ),
            apiReq(
                "POST",
                "/api/auth/complete-onboarding",
                {
                    name: "Rohan Das",
                    usn: "CS2026-053",
                    dob: "2003-10-18",
                    preferredName: "Rohan 2",
                    bio: "Race thread 2",
                    quizAnswers: { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["d"], 4: ["a"], 5: ["b"] },
                },
                { Authorization: `Bearer ${rohanToken}` }
            ),
        ]);

        const statuses = [race1.status, race2.status].sort();
        assert(statuses[0] === 200 && statuses[1] === 409,
            `Simultaneous race test: exactly one succeeded (200) and one failed (409) [Got: ${statuses[0]}, ${statuses[1]}]`);

        const rohanUserCount = await User.countDocuments({ email: "rohan.das@univ.edu" });
        assert(rohanUserCount === 1, "Exactly one User document created in MongoDB");

        // ==========================================
        // TEST 8: Retired Legacy Registration Endpoints (403 Forbidden)
        // ==========================================
        console.log("\n--- TEST 8: Retired Registration Endpoints (403 Forbidden) ---");
        const legacyRegister = await apiReq("POST", "/api/auth/register", {
            email: "legacy@univ.edu",
            password: "Password123!",
        });
        assert(legacyRegister.status === 403, "POST /api/auth/register returns 403 Forbidden");

        const legacyStep1 = await apiReq("POST", "/api/auth/register-step1", {
            email: "legacy@univ.edu",
            password: "Password123!",
        });
        assert(legacyStep1.status === 403, "POST /api/auth/register-step1 returns 403 Forbidden");

    } finally {
        if (server) server.close();
        if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log("\n====================================================");
    console.log(`STAGE 3 PART B RESULTS: ${passed} passed, ${failed} failed`);
    console.log("====================================================\n");

    if (failed > 0) {
        process.exit(1);
    }
}

runStage3PartBTests().catch((err) => {
    console.error("Test error:", err);
    process.exit(1);
});