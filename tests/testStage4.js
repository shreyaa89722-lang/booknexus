/**
 * Stage 4: Password Reset endpoints, uniform timing, atomic consumption, tokenVersion revocation.
 * Runs against mongodb-memory-server ONLY.
 * Run: node tests/testStage4.js
 */
// Suppress email sends in all test environments — must come before any require() of backend modules
process.env.RESEND_API_KEY = "";
process.env.RESEND_TEST_RECIPIENT = "";

const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = require("crypto").randomBytes(32).toString("hex");
}
process.env.NODE_ENV = "test";
process.env.REGISTER_START_MIN_MS = "300"; // Test floor

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const User = require("../backend/models/user");
const OneTimeCode = require("../backend/models/OneTimeCode");
const OtpRateLimit = require("../backend/models/OtpRateLimit");
const { sha256 } = require("../backend/utils/secure");
const otpGuard = require("../backend/services/otpGuard");
const authRoutes = require("../backend/routes/authroutes");
const emailService = require("../backend/services/emailService");

let lastDispatchedEmail = null;
emailService.sendRawEmail = async (opts) => {
    lastDispatchedEmail = opts;
    return { success: true, ok: true };
};

let passed = 0;
let failed = 0;
const check = (cond, msg) => {
    if (cond) { passed++; console.log("  ✓ " + msg); }
    else { failed++; console.log("  ✗ " + msg); }
};

let server, port, baseUrl;

async function postJson(endpoint, body) {
    return new Promise((resolve, reject) => {
        const payload = JSON.stringify(body || {});
        const req = http.request(baseUrl + endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
            },
        }, (res) => {
            let data = "";
            res.on("data", chunk => data += chunk);
            res.on("end", () => {
                let json = {};
                try { json = JSON.parse(data); } catch (e) { json = { raw: data }; }
                resolve({ status: res.statusCode, body: json });
            });
        });
        req.on("error", reject);
        req.write(payload);
        req.end();
    });
}

(async () => {
    console.log("====================================================");
    console.log(" Stage 4: Password Reset & Retired Route Verification");
    console.log("====================================================");

    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await User.init();
    await OneTimeCode.init();
    await OtpRateLimit.init();

    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);

    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, resolve));
    port = server.address().port;
    baseUrl = `http://127.0.0.1:${port}/api/auth`;

    try {
        console.log("\n[4.1] studentForgotPassword checks");
        // Seed users
        const studentOldPass = "CurrentPassword123!";

        const student = await User.create({
            name: "Alice Student",
            email: "alice@student.test",
            role: "student",
            accountStatus: "active",
            password: studentOldPass,
            tokenVersion: 1,
        });

        const librarian = await User.create({
            name: "Bob Librarian",
            email: "bob@library.test",
            role: "librarian",
            accountStatus: "active",
            password: studentOldPass,
            tokenVersion: 1,
        });

        const admin = await User.create({
            name: "Charlie Admin",
            email: "charlie@admin.test",
            role: "admin",
            accountStatus: "active",
            password: studentOldPass,
            tokenVersion: 1,
        });

        // 1. Unknown email
        const t0 = Date.now();
        const resUnknown = await postJson("/student/forgot-password", { email: "ghost@school.edu" });
        const elapsedUnknown = Date.now() - t0;
        check(resUnknown.status === 200, "Unknown email returns 200");
        check(Boolean(resUnknown.body && resUnknown.body.message && resUnknown.body.message.includes("If an active student account exists")), "Returns generic message for unknown email");
        check(elapsedUnknown >= 280, `Timing padding applied (${elapsedUnknown}ms >= 300ms floor)`);
        const ghostCode = await OneTimeCode.findOne({ email: "ghost@school.edu" });
        check(!ghostCode, "No OneTimeCode created for unknown email");

        // 2. Librarian email
        const resLib = await postJson("/student/forgot-password", { email: "bob@library.test" });
        check(resLib.status === 200, "Librarian email returns generic 200");
        const libCode = await OneTimeCode.findOne({ email: "bob@library.test" });
        check(!libCode, "No OneTimeCode created for librarian email");

        // 3. Valid Student email
        lastDispatchedEmail = null;
        const resStudent = await postJson("/student/forgot-password", { email: "alice@student.test" });
        check(resStudent.status === 200, "Active student returns generic 200");
        check(resStudent.body.message === resUnknown.body.message, "Student response message identical to unknown response");
        const aliceCode = await OneTimeCode.findOne({ email: "alice@student.test", purpose: "reset" });
        check(!!aliceCode, "OneTimeCode created for student with purpose=reset");
        check(aliceCode.meta && aliceCode.meta.kind === "forgot", "OneTimeCode has meta.kind=forgot");

        // 4. Rate limiting cooldown (immediate retry)
        const resCooldown = await postJson("/student/forgot-password", { email: "alice@student.test" });
        check(resCooldown.status === 429, "Immediate repeat request hits cooldown 429");

        console.log("\n[4.2] studentResetPassword checks");
        // Release cooldown/lock for testing
        await OtpRateLimit.deleteMany({});

        // Create a known code for alice
        const plainCode = "654321";
        await OneTimeCode.deleteMany({ email: "alice@student.test" });
        await OneTimeCode.create({
            purpose: "reset",
            email: "alice@student.test",
            codeHash: sha256(plainCode),
            meta: { kind: "forgot", userId: student._id },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });

        // 1. Wrong code increments attempts
        const resWrong = await postJson("/student/reset-password", {
            email: "alice@student.test",
            code: "999999",
            password: "BrandNewPassword123!",
        });
        check(resWrong.status === 400, "Wrong code returns 400");
        const otcAfterWrong = await OneTimeCode.findOne({ email: "alice@student.test", purpose: "reset" });
        check(otcAfterWrong.attempts === 1, "Wrong code incremented attempts to 1");

        // 2. Lock after 5 wrong codes
        await postJson("/student/reset-password", { email: "alice@student.test", code: "111111", password: "BrandNewPassword123!" });
        await postJson("/student/reset-password", { email: "alice@student.test", code: "222222", password: "BrandNewPassword123!" });
        await postJson("/student/reset-password", { email: "alice@student.test", code: "333333", password: "BrandNewPassword123!" });
        const res5th = await postJson("/student/reset-password", { email: "alice@student.test", code: "444444", password: "BrandNewPassword123!" });
        check(res5th.status === 400 || res5th.status === 429, "5th wrong attempt triggers lock");
        const resLocked = await postJson("/student/reset-password", { email: "alice@student.test", code: plainCode, password: "BrandNewPassword123!" });
        check(resLocked.status === 429, "Locked account returns 429 even with correct code");
        check(resLocked.body.message.includes("locked"), "Returns locked error message directing to administrator");

        // Unlock alice for further tests
        await otpGuard.clearRegistrationLock("alice@student.test", "reset");
        await OneTimeCode.deleteMany({ email: "alice@student.test" });

        // 3. Password length check
        await OneTimeCode.create({
            purpose: "reset",
            email: "alice@student.test",
            codeHash: sha256(plainCode),
            meta: { kind: "forgot", userId: student._id },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });
        const resShort = await postJson("/student/reset-password", {
            email: "alice@student.test",
            code: plainCode,
            password: "short",
        });
        check(resShort.status === 400 && resShort.body.message.includes("8 and 72"), "Short password (<8) rejected");

        // 4. Same password rejected
        const resSame = await postJson("/student/reset-password", {
            email: "alice@student.test",
            code: plainCode,
            password: studentOldPass,
        });
        check(resSame.status === 400 && resSame.body.message && resSame.body.message.includes("same as your current"), "Current password rejected as new password");

        // 5. Successful reset: code consumed, tokenVersion incremented, NO token returned
        const newGoodPass = "BrandNewValidPassword123!";
        const resSuccess = await postJson("/student/reset-password", {
            email: "alice@student.test",
            code: plainCode,
            password: newGoodPass,
        });
        check(resSuccess.status === 200, "Successful reset returns 200");
        check(!resSuccess.body.token && !resSuccess.body.data, "Reset response contains no token");

        const studentAfter = await User.findById(student._id).select("+password +tokenVersion");
        check(studentAfter.tokenVersion === 2, "User tokenVersion incremented from 1 to 2");
        const passMatch = await bcrypt.compare(newGoodPass, studentAfter.password);
        check(passMatch === true, "New password correctly hashed and saved");

        // 6. Code reuse prevented
        const resReuse = await postJson("/student/reset-password", {
            email: "alice@student.test",
            code: plainCode,
            password: "YetAnotherPassword123!",
        });
        check(resReuse.status === 400, "Reusing consumed code is rejected with 400");

        // 7. Race condition on studentResetPassword
        const raceCode = "123789";
        await OneTimeCode.create({
            purpose: "reset",
            email: "alice@student.test",
            codeHash: sha256(raceCode),
            meta: { kind: "forgot", userId: student._id },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });
        const [race1, race2] = await Promise.all([
            postJson("/student/reset-password", { email: "alice@student.test", code: raceCode, password: "PassAttemptA#2026" }),
            postJson("/student/reset-password", { email: "alice@student.test", code: raceCode, password: "PassAttemptB#2026" }),
        ]);
        const statuses = [race1.status, race2.status].sort();
        check(statuses[0] === 200 && statuses[1] === 400, "Race condition: exactly one reset succeeds (200) and one fails (400)");

        console.log("\n[4.3] setPassword checks");
        const setupTokenHex = crypto.randomBytes(32).toString("hex");
        await OneTimeCode.create({
            purpose: "reset",
            email: "bob@library.test",
            codeHash: sha256(setupTokenHex),
            meta: { kind: "setup", userId: librarian._id },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        });

        // 1. Invalid token format
        const resInvalidFormat = await postJson("/set-password", { token: "bad-token", password: "NewLibrarianPass123!" });
        check(resInvalidFormat.status === 400, "Non-64-hex token rejected with 400");

        // 2. Reject admin set-password
        const adminTokenHex = crypto.randomBytes(32).toString("hex");
        await OneTimeCode.create({
            purpose: "reset",
            email: "charlie@admin.test",
            codeHash: sha256(adminTokenHex),
            meta: { kind: "setup", userId: admin._id },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        });
        const resAdminSet = await postJson("/set-password", { token: adminTokenHex, password: "NewAdminPass123!" });
        check(resAdminSet.status === 400, "Set-password for admin user rejected with 400");

        // 3. Valid set-password for librarian
        const resLibSet = await postJson("/set-password", { token: setupTokenHex, password: "NewLibrarianPass123!" });
        check(resLibSet.status === 200, "Valid set-password for librarian returns 200");
        const libAfter = await User.findById(librarian._id).select("+tokenVersion");
        check(libAfter.tokenVersion === 2, "Librarian tokenVersion incremented to 2");

        // 4. Token cannot be reused
        const resLibReuse = await postJson("/set-password", { token: setupTokenHex, password: "AnotherLibrarianPass123!" });
        check(resLibReuse.status === 400, "Reused set-password token rejected with 400");

        // 5. Race condition on set-password
        const raceSetToken = crypto.randomBytes(32).toString("hex");
        await OneTimeCode.create({
            purpose: "reset",
            email: "bob@library.test",
            codeHash: sha256(raceSetToken),
            meta: { kind: "setup", userId: librarian._id },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        });
        const [setRace1, setRace2] = await Promise.all([
            postJson("/set-password", { token: raceSetToken, password: "RacePasswordA#1" }),
            postJson("/set-password", { token: raceSetToken, password: "RacePasswordB#1" }),
        ]);
        const setStatuses = [setRace1.status, setRace2.status].sort();
        check(setStatuses[0] === 200 && setStatuses[1] === 400, "Race condition on set-password: exactly one succeeds (200) and one fails (400)");

        console.log("\n[4.4] Retired endpoints return 410 Gone");
        const retiredPaths = [
            "/forgot-password/request-otp",
            "/forgot-password/verify-otp",
            "/forgot-password/reset-password",
            "/forgot-password",
            "/reset-password",
        ];
        for (const p of retiredPaths) {
            const res = await postJson(p, { email: "alice@student.test" });
            check(res.status === 410, `POST ${p} returns 410 Gone`);
        }

    } catch (err) {
        console.error("INNER ERROR IN TEST SUITE:", err);
        failed++;
    } finally {
        if (server) server.close();
        await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log(`\nStage 4 Test Results: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exit(1);
})().catch((err) => {
    console.error("FATAL ERROR IN TEST SUITE:", err);
    process.exit(1);
});
