/**
 * Stage 6: Google Login with Number Matching Verification.
 * Runs against mongodb-memory-server ONLY.
 * Run: node tests/testStage6.js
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

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const jwt = require("jsonwebtoken");

const User = require("../backend/models/user");
const CollegeStudent = require("../backend/models/collegeStudent");
const GoogleChallenge = require("../backend/models/googleChallenge");
const authRoutes = require("../backend/routes/authroutes");
const emailService = require("../backend/services/emailService");
emailService.sendRawEmail = async () => ({ success: true, ok: true });
const emailEventService = require("../backend/services/emailEventService");
emailEventService.onUserLogin = async () => {};
emailEventService.onUserRegistered = async () => {};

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

async function getJson(endpoint) {
    return new Promise((resolve, reject) => {
        const req = http.request(baseUrl + endpoint, {
            method: "GET",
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
        req.end();
    });
}

(async () => {
    console.log("====================================================");
    console.log(" Stage 6: Google Login with Number Matching Test");
    console.log("====================================================");

    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await User.init();
    await CollegeStudent.init();
    await GoogleChallenge.init();

    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);

    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, resolve));
    port = server.address().port;
    baseUrl = `http://127.0.0.1:${port}/api/auth`;

    try {
        console.log("\n[6.1] Roster Gating on Google Login");
        // 1. Student not on roster
        const resUnregistered = await postJson("/student/google", {
            credential: "mock-google-token:stranger@unknown.edu:gid-stranger:Stranger",
        });
        check(resUnregistered.status === 403, "Unregistered Google student rejected with 403 Forbidden");
        check(resUnregistered.body.message.includes("not registered with your college"), "Returns approved college roster message");

        // 2. Inactive roster student
        await CollegeStudent.create({
            email: "inactive@college.edu",
            name: "Inactive Student",
            usn: "4MC23CB099",
            active: false,
        });
        const resInactive = await postJson("/student/google", {
            credential: "mock-google-token:inactive@college.edu:gid-inactive:Inactive",
        });
        check(resInactive.status === 403, "Inactive roster student rejected with 403 Forbidden");

        // 3. Active roster student
        await CollegeStudent.create({
            email: "student1@college.edu",
            name: "First Student",
            usn: "4MC23CB001",
            active: true,
        });

        console.log("\n[6.2] Challenge Generation (2-digit Number Matching)");
        const resChallenge = await postJson("/student/google", {
            credential: "mock-google-token:student1@college.edu:gid-001:First Student",
        });
        check(resChallenge.status === 200, "Active roster student initiates challenge with 200 OK");
        check(!!resChallenge.body.challengeId, "Returns challengeId");
        check(!!resChallenge.body.secret, "Returns secret");
        check(typeof resChallenge.body.displayedNumber === "number", "Returns displayedNumber");
        check(resChallenge.body.displayedNumber >= 10 && resChallenge.body.displayedNumber <= 99, "displayedNumber is 2-digit (10-99)");
        check(Array.isArray(resChallenge.body.options) && resChallenge.body.options.length === 3, "Returns 3 options");
        check(resChallenge.body.options.includes(resChallenge.body.displayedNumber), "Options array contains displayedNumber");

        const dbChallenge = await GoogleChallenge.findById(resChallenge.body.challengeId);
        check(!!dbChallenge, "GoogleChallenge record saved to database");
        check(dbChallenge.attempts === 0, "Initial attempts = 0");
        check(dbChallenge.usedAt === null, "Initial usedAt = null");

        console.log("\n[6.3] Number Matching Confirmation & Incorrect Guess Handling");
        const { challengeId, secret, displayedNumber, options } = resChallenge.body;
        const wrongOption = options.find(n => n !== displayedNumber);

        // 1. Wrong number guess
        const resWrong1 = await postJson("/student/google/confirm-number", {
            challengeId,
            secret,
            selectedNumber: wrongOption,
        });
        check(resWrong1.status === 400, "Wrong number guess returns 400");
        check(resWrong1.body.message.includes("Incorrect number selected"), "Helpful error message returned");
        const afterWrong1 = await GoogleChallenge.findById(challengeId);
        check(afterWrong1.attempts === 1, "Attempts incremented to 1");

        // 2. Second wrong guess
        await postJson("/student/google/confirm-number", { challengeId, secret, selectedNumber: wrongOption });
        const afterWrong2 = await GoogleChallenge.findById(challengeId);
        check(afterWrong2.attempts === 2, "Attempts incremented to 2");

        // 3. Third wrong guess triggers lock
        const resWrong3 = await postJson("/student/google/confirm-number", { challengeId, secret, selectedNumber: wrongOption });
        check(resWrong3.status === 429, "Third wrong guess returns 429 Too Many Attempts");
        const afterWrong3 = await GoogleChallenge.findById(challengeId);
        check(afterWrong3.attempts === 3, "Attempts = 3");

        // 4. Further attempt on locked challenge
        const resLocked = await postJson("/student/google/confirm-number", { challengeId, secret, selectedNumber: displayedNumber });
        check(resLocked.status === 429, "Locked challenge rejects even correct number with 429");

        console.log("\n[6.4] Successful Confirmations Across User States");
        // State A: Brand new student (no User record yet) -> returns Google pre-account token
        await CollegeStudent.create({
            email: "newstudent@college.edu",
            name: "Newbie Student",
            usn: "4MC23CB002",
            active: true,
        });
        const resNewbieStart = await postJson("/student/google", {
            credential: "mock-google-token:newstudent@college.edu:gid-newbie:Newbie Student",
        });
        const resNewbieConfirm = await postJson("/student/google/confirm-number", {
            challengeId: resNewbieStart.body.challengeId,
            secret: resNewbieStart.body.secret,
            selectedNumber: resNewbieStart.body.displayedNumber,
        });
        check(resNewbieConfirm.status === 200, "Brand new student confirmed with 200");
        check(resNewbieConfirm.body.needsOnboarding === true, "Indicates needsOnboarding: true");
        const decodedNewbie = jwt.verify(resNewbieConfirm.body.token, process.env.JWT_SECRET);
        check(decodedNewbie.purpose === "google_onboarding", "Token purpose is 'google_onboarding'");
        check(decodedNewbie.email === "newstudent@college.edu", "Token carries verified email");

        // Replay of consumed challenge
        const resReplay = await postJson("/student/google/confirm-number", {
            challengeId: resNewbieStart.body.challengeId,
            secret: resNewbieStart.body.secret,
            selectedNumber: resNewbieStart.body.displayedNumber,
        });
        check(resReplay.status === 400, "Replaying already-consumed challenge returns 400");

        // State B: Existing user with incomplete registration -> returns user onboarding token
        await CollegeStudent.create({
            email: "incomplete@college.edu",
            name: "Incomplete User",
            usn: "4MC23CB003",
            active: true,
        });
        const incompleteUser = await User.create({
            name: "Incomplete User",
            email: "incomplete@college.edu",
            googleId: "gid-inc",
            role: "student",
            registrationCompleted: false,
            tokenVersion: 1,
        });
        const resIncompleteStart = await postJson("/student/google", {
            credential: "mock-google-token:incomplete@college.edu:gid-inc:Incomplete User",
        });
        const resIncompleteConfirm = await postJson("/student/google/confirm-number", {
            challengeId: resIncompleteStart.body.challengeId,
            secret: resIncompleteStart.body.secret,
            selectedNumber: resIncompleteStart.body.displayedNumber,
        });
        check(resIncompleteConfirm.status === 200, "Incomplete user confirmed with 200");
        check(resIncompleteConfirm.body.needsOnboarding === true, "Indicates needsOnboarding: true");
        const decodedIncomplete = jwt.verify(resIncompleteConfirm.body.token, process.env.JWT_SECRET);
        check(decodedIncomplete.purpose === "onboarding", "Token purpose is 'onboarding'");
        check(String(decodedIncomplete.id) === String(incompleteUser._id), "Token carries user id");

        // State C: Fully completed existing student -> returns standard session login token
        await CollegeStudent.create({
            email: "complete@college.edu",
            name: "Complete Student",
            usn: "4MC23CB004",
            active: true,
        });
        const completeUser = await User.create({
            name: "Complete Student",
            email: "complete@college.edu",
            googleId: "gid-comp",
            role: "student",
            usn: "4MC23CB004",
            registrationCompleted: true,
            quizCompleted: true,
            tokenVersion: 1,
        });
        const resCompleteStart = await postJson("/student/google", {
            credential: "mock-google-token:complete@college.edu:gid-comp:Complete Student",
        });
        const resCompleteConfirm = await postJson("/student/google/confirm-number", {
            challengeId: resCompleteStart.body.challengeId,
            secret: resCompleteStart.body.secret,
            selectedNumber: resCompleteStart.body.displayedNumber,
        });
        check(resCompleteConfirm.status === 200, "Complete student confirmed with 200");
        check(!resCompleteConfirm.body.needsOnboarding, "needsOnboarding is false / not set");
        const decodedComplete = jwt.verify(resCompleteConfirm.body.token, process.env.JWT_SECRET);
        check(decodedComplete.purpose === "session", "Standard session token has purpose='session'");
        check(String(decodedComplete.id) === String(completeUser._id), "Token carries complete user id");

        // State D: Suspended student -> returns 403
        await CollegeStudent.create({
            email: "suspended@college.edu",
            name: "Suspended Student",
            usn: "4MC23CB005",
            active: true,
        });
        await User.create({
            name: "Suspended Student",
            email: "suspended@college.edu",
            googleId: "gid-susp",
            role: "student",
            accountStatus: "suspended",
            registrationCompleted: true,
            tokenVersion: 1,
        });
        const resSuspStart = await postJson("/student/google", {
            credential: "mock-google-token:suspended@college.edu:gid-susp:Suspended Student",
        });
        const resSuspConfirm = await postJson("/student/google/confirm-number", {
            challengeId: resSuspStart.body.challengeId,
            secret: resSuspStart.body.secret,
            selectedNumber: resSuspStart.body.displayedNumber,
        });
        check(resSuspConfirm.status === 403, "Suspended student rejected on confirmation with 403");

        console.log("\n[6.5] Retired Google routes return 410 Gone");
        const resRetiredInfo = await getJson("/google/challenge-info?token=abc");
        check(resRetiredInfo.status === 410, "GET /google/challenge-info returns 410 Gone");

        const resRetiredVerify = await postJson("/google/verify-challenge", { token: "abc", selectedNumber: 12 });
        check(resRetiredVerify.status === 410, "POST /google/verify-challenge returns 410 Gone");

        const resRetiredPoll = await getJson("/google/poll-status?pollToken=abc");
        check(resRetiredPoll.status === 410, "GET /google/poll-status returns 410 Gone");

    } catch (err) {
        console.error("FATAL ERROR IN TEST SUITE:", err);
        failed++;
    } finally {
        if (server) server.close();
        await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log(`\nStage 6 Test Results: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exit(1);
})();
