/**
 * Stage 3 Part B.3: atomic orphan claims, OTP guard, uniform locking.
 * Runs against mongodb-memory-server ONLY. Never touches Atlas.
 * Run:  node tests/testStage3PartB3.js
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
process.env.REGISTER_START_MIN_MS = "300"; // 300ms minimum padding for test execution speed

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const jwt = require("jsonwebtoken");

const User = require("../backend/models/user");
const CollegeStudent = require("../backend/models/collegeStudent");
const OtpRateLimit = require("../backend/models/OtpRateLimit");
const OneTimeCode = require("../backend/models/OneTimeCode");
const { claimRosterRow, releaseRosterClaim } = require("../backend/services/rosterClaimService");
const otp = require("../backend/services/otpGuard");
const authRoutes = require("../backend/routes/authroutes");
const { protect } = require("../backend/middleware/authMiddleware");
const emailService = require("../backend/services/emailService");
emailService.sendRawEmail = async () => ({ success: true, ok: true });
const emailEventService = require("../backend/services/emailEventService");
emailEventService.onUserRegistered = async () => {};
emailEventService.onUserLogin = async () => {};

let passed = 0;
let failed = 0;
const check = (cond, msg) => {
    if (cond) { passed++; console.log("  ✓ " + msg); }
    else { failed++; console.log("  ✗ " + msg); }
};
const oid = () => new mongoose.Types.ObjectId();
const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000);
let seq = 0;

// Raw inserts bypass schema validation so the tests do not depend on required fields.
async function seedRoster(extra = {}) {
    const _id = oid();
    seq++;
    await CollegeStudent.collection.insertOne({
        _id,
        name: "Test Student",
        email: `student${seq}@univ.edu`,
        usn: `4MC23CB${String(seq).padStart(3, "0")}`,
        active: true,
        claimedBy: null,
        claimedAt: null,
        ...extra,
    });
    return _id;
}
async function seedUser(_id) {
    await User.collection.insertOne({ _id, email: `u${_id}@univ.edu`, role: "student" });
}
const newEmail = () => `probe${++seq}@example.com`;
async function sendWithoutCooldown(email) {
    await OtpRateLimit.updateOne({ email, purpose: "register" }, { $set: { lastSentAt: minutesAgo(2) } });
    return otp.reserveSend(email);
}

(async () => {
    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await OtpRateLimit.init(); // builds the unique (email, purpose) index the guard depends on
    await CollegeStudent.init();
    await User.init();
    await OneTimeCode.init();

    console.log("====================================================");
    console.log("STAGE 3 PART B.3: Atomic claims and OTP guard");
    console.log("====================================================");
    console.log(`In-memory MongoDB: ${mongoose.connection.host}/${mongoose.connection.name}\n`);

    console.log("--- Roster claims ---");
    {
        const rid = await seedRoster();
        const r = await Promise.all([claimRosterRow(rid), claimRosterRow(rid)]);
        check(r.filter((x) => x.ok).length === 1, "two simultaneous FRESH claims: exactly one wins");
        const row = await CollegeStudent.findById(rid).lean();
        check(row.claimedBy && row.claimedAt, "winner's claimedBy and claimedAt are stored");
    }
    {
        const rid = await seedRoster({ claimedBy: oid(), claimedAt: minutesAgo(5) });
        const r = await Promise.all([claimRosterRow(rid), claimRosterRow(rid)]);
        check(r.filter((x) => x.ok).length === 1, "two simultaneous ORPHAN reclaims (no user, 5 min old): exactly one wins");
        const loser = r.find((x) => !x.ok);
        check(loser && loser.reason === "in_progress", "the loser is told registration is in progress");
    }
    {
        const rid = await seedRoster({ claimedBy: oid(), claimedAt: minutesAgo(0.5) });
        const r = await claimRosterRow(rid);
        check(!r.ok && r.reason === "in_progress", "orphan younger than 2 minutes is NOT reclaimable");
    }
    {
        const uid = oid();
        await seedUser(uid);
        const rid = await seedRoster({ claimedBy: uid, claimedAt: minutesAgo(60 * 24) });
        const r = await claimRosterRow(rid);
        check(!r.ok && r.reason === "registered", "completed registration older than 2 minutes cannot be reclaimed");
        const row = await CollegeStudent.findById(rid).lean();
        check(String(row.claimedBy) === String(uid), "its claimedBy is unchanged");
    }
    {
        const rid = await seedRoster({ active: false });
        const r = await claimRosterRow(rid);
        check(!r.ok && r.reason === "not_found", "inactive roster rows cannot be claimed");
    }
    {
        const rid = await seedRoster();
        const claim = await claimRosterRow(rid);
        await releaseRosterClaim(rid, oid());
        let row = await CollegeStudent.findById(rid).lean();
        check(String(row.claimedBy) === String(claim.userId), "release by a different id does nothing");
        await releaseRosterClaim(rid, claim.userId);
        row = await CollegeStudent.findById(rid).lean();
        check(row.claimedBy === null, "release by the owner frees the row");
    }

    console.log("\n--- OTP send limit ---");
    {
        const e = newEmail();
        const r = await Promise.all([otp.reserveSend(e), otp.reserveSend(e)]);
        check(r.filter((x) => x.ok).length === 1, "two simultaneous sends: exactly one reserved");
    }
    {
        const e = newEmail();
        const a = await otp.reserveSend(e);
        const b = await otp.reserveSend(e);
        check(a.ok && !b.ok && b.reason === "limited", "second send inside 60 seconds is limited");
    }
    {
        const e = newEmail();
        let ok = 0;
        await otp.reserveSend(e); ok++;
        for (let i = 0; i < 4; i++) { const r = await sendWithoutCooldown(e); if (r.ok) ok++; }
        const sixth = await sendWithoutCooldown(e);
        check(ok === 5 && !sixth.ok && sixth.reason === "limited", "5 sends allowed per hour, the 6th is limited");
    }
    {
        const e = newEmail();
        await otp.reserveSend(e);
        await otp.releaseSend(e);
        const d = await OtpRateLimit.findOne({ email: e, purpose: "register" }).lean();
        check(d.sendCount === 0, "releaseSend gives back a send that was never delivered");
    }
    {
        const e = newEmail();
        await OtpRateLimit.collection.insertOne({
            email: e, purpose: "register", sendCount: 5, failedAttempts: 5, isLocked: true,
            lastSentAt: minutesAgo(90), expiresAt: minutesAgo(1),
        });
        const r = await otp.reserveSend(e);
        check(r.ok, "an expired window (TTL not yet run) does not block a new send");
    }

    console.log("\n--- Failed codes and lock ---");
    {
        const e = newEmail(); // never sent a code: behaves like an ineligible address
        for (let i = 0; i < 4; i++) await otp.recordFailedCode(e);
        check(!(await otp.isLocked(e)), "4 wrong codes: not locked yet");
        await otp.recordFailedCode(e);
        check(await otp.isLocked(e), "5 wrong codes lock an email that was never sent a code (same as eligible ones)");
        const r = await otp.reserveSend(e);
        check(!r.ok && r.reason === "locked", "start refuses a locked email with the lock reason");
        const d = await OtpRateLimit.findOne({ email: e, purpose: "register" }).lean();
        const minutesLeft = (d.expiresAt.getTime() - Date.now()) / 60000;
        check(minutesLeft > 55 && minutesLeft <= 60.1, "lock lasts about 1 hour from the moment of locking");
    }
    {
        const e = newEmail();
        await otp.reserveSend(e);
        await otp.recordFailedCode(e);
        await otp.recordFailedCode(e);
        await otp.recordFailedCode(e);
        const r = await sendWithoutCooldown(e);
        const d = await OtpRateLimit.findOne({ email: e, purpose: "register" }).lean();
        check(r.ok && d.failedAttempts === 3, "a resend does NOT reset failed attempts");
    }
    {
        const e = newEmail();
        await Promise.all([1, 2, 3, 4, 5].map(() => otp.recordFailedCode(e)));
        const d = await OtpRateLimit.findOne({ email: e, purpose: "register" }).lean();
        check(d.failedAttempts === 5 && d.isLocked === true, "5 simultaneous wrong codes are all counted and lock the email");
    }
    {
        const e = newEmail();
        await otp.recordFailedCode(e);
        await otp.clearFailedAttempts(e);
        const d = await OtpRateLimit.findOne({ email: e, purpose: "register" }).lean();
        check(d.failedAttempts === 0, "clearFailedAttempts resets the counter after a successful registration");
    }
    {
        const e = newEmail();
        for (let i = 0; i < 5; i++) await otp.recordFailedCode(e);
        await otp.clearRegistrationLock(e);
        check(!(await otp.isLocked(e)), "admin unlock clears the lock");
        const r = await otp.reserveSend(e);
        check(r.ok, "after an admin unlock the student can request a code again");
    }

    // ==========================================
    // ROUTE-LEVEL TESTS (1 to 6)
    // ==========================================
    console.log("\n--- Route-Level Hardening Tests ---");

    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    app.get("/api/rentals", protect, (req, res) => {
        res.json({ success: true, message: "Rentals list" });
    });
    app.use((err, req, res, next) => {
        const statusCode = res.statusCode && res.statusCode !== 200 ? res.statusCode : 500;
        res.status(statusCode).json({ success: false, message: err.message });
    });

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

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

    // 1. /start for eligible and ineligible returns same status, body, and minimum padding
    {
        const eligibleUsn = "4MC23CB101";
        const eligibleEmail = "eligible.student@univ.edu";
        await CollegeStudent.create({
            name: "Eligible Student",
            email: eligibleEmail,
            usn: eligibleUsn,
            dob: "2003-05-10",
            active: true,
        });

        const ineligibleEmail = "ineligible.outsider@gmail.com";
        const ineligibleUsn = "4MC23CB999";

        const t0Eligible = Date.now();
        const resEligible = await apiReq("POST", "/api/auth/student/register/start", {
            email: eligibleEmail,
            usn: eligibleUsn,
        });
        const elapsedEligible = Date.now() - t0Eligible;

        const t0Ineligible = Date.now();
        const resIneligible = await apiReq("POST", "/api/auth/student/register/start", {
            email: ineligibleEmail,
            usn: ineligibleUsn,
        });
        const elapsedIneligible = Date.now() - t0Ineligible;

        check(resEligible.status === 200 && resIneligible.status === 200, "1. /start for eligible and ineligible both return 200 OK");
        check(
            resEligible.data.message === resIneligible.data.message &&
            resEligible.data.message.includes("If the submitted email and USN match college records"),
            "1. /start returns identical generic body for eligible and ineligible"
        );
        check(
            elapsedEligible >= 280 && elapsedIneligible >= 280,
            `1. /start padded to at least REGISTER_START_MIN_MS (Eligible: ${elapsedEligible}ms, Ineligible: ${elapsedIneligible}ms)`
        );
    }

    // 2. After hourly cap, eligible and ineligible both get identical 429
    {
        const capEligibleEmail = "cap.eligible@univ.edu";
        await CollegeStudent.create({
            name: "Cap Eligible",
            email: capEligibleEmail,
            usn: "4MC23CB102",
            dob: "2003-05-11",
            active: true,
        });
        const capIneligibleEmail = "cap.ineligible@example.com";

        await OtpRateLimit.create({
            email: capEligibleEmail,
            purpose: "register",
            sendCount: 5,
            lastSentAt: minutesAgo(2),
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        });
        await OtpRateLimit.create({
            email: capIneligibleEmail,
            purpose: "register",
            sendCount: 5,
            lastSentAt: minutesAgo(2),
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        });

        const resCapEligible = await apiReq("POST", "/api/auth/student/register/start", {
            email: capEligibleEmail,
            usn: "4MC23CB102",
        });
        const resCapIneligible = await apiReq("POST", "/api/auth/student/register/start", {
            email: capIneligibleEmail,
            usn: "4MC23CB998",
        });

        check(resCapEligible.status === 429 && resCapIneligible.status === 429, "2. After hourly cap, both get 429 Too Many Requests");
        check(resCapEligible.data.message === resCapIneligible.data.message, "2. Identical 429 message returned for both");
    }

    // 3. Five wrong codes sent to /verify for an email with no code produce the lock message (same as eligible)
    {
        const noCodeEmail = "nocode.probe@example.com";
        for (let i = 0; i < 4; i++) {
            await apiReq("POST", "/api/auth/student/register/verify", {
                email: noCodeEmail,
                usn: "4MC23CB555",
                code: "999999",
            });
        }
        // 5th attempt triggers lock
        const fifth = await apiReq("POST", "/api/auth/student/register/verify", {
            email: noCodeEmail,
            usn: "4MC23CB555",
            code: "999999",
        });
        // 6th attempt is blocked with 429 lock message
        const sixth = await apiReq("POST", "/api/auth/student/register/verify", {
            email: noCodeEmail,
            usn: "4MC23CB555",
            code: "999999",
        });

        check(sixth.status === 429, "3. Five wrong codes for email with no code produce 429 lock on subsequent verify");
        check(sixth.data.message.includes("Registration is locked for this email for 1 hour"), "3. Lock message instructs student to contact administrator");
    }

    // 4. /verify with a missing code (no code in DB) and with a wrong code returns same message and status
    {
        const missingCodeEmail = "missingcode@example.com";
        const resMissing = await apiReq("POST", "/api/auth/student/register/verify", {
            email: missingCodeEmail,
            usn: "4MC23CB777",
            code: "123456",
        });

        const wrongCodeEmail = "wrongcode@univ.edu";
        await CollegeStudent.create({
            name: "Wrong Code Student",
            email: wrongCodeEmail,
            usn: "4MC23CB778",
            active: true,
        });
        // Create an actual code
        const crypto = require("crypto");
        await OneTimeCode.create({
            email: wrongCodeEmail,
            purpose: "register",
            codeHash: crypto.createHash("sha256").update("888888").digest("hex"),
            meta: { usn: "4MC23CB778" },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });
        const resWrong = await apiReq("POST", "/api/auth/student/register/verify", {
            email: wrongCodeEmail,
            usn: "4MC23CB778",
            code: "000000",
        });

        check(resMissing.status === 400 && resWrong.status === 400, "4. Both missing code in DB and wrong code return 400");
        check(
            resMissing.data.message === "Invalid or expired verification code." &&
            resWrong.data.message === "Invalid or expired verification code.",
            "4. Both return identical 'Invalid or expired verification code.' message"
        );
    }

    // 5. Abandoned sign-up (problem 7): /verify succeeds, student stops, signs in with password, gets needsOnboarding: true
    {
        const abandonEmail = "abandoned.student@univ.edu";
        const abandonUsn = "4MC23CB888";
        await CollegeStudent.create({
            name: "Naveen Kumar",
            email: abandonEmail,
            usn: abandonUsn,
            dob: "2003-09-20",
            active: true,
        });
        const crypto = require("crypto");
        const realCode = "741258";
        await OneTimeCode.create({
            email: abandonEmail,
            purpose: "register",
            codeHash: crypto.createHash("sha256").update(realCode).digest("hex"),
            meta: { usn: abandonUsn },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });

        // /verify succeeds
        const verifyRes = await apiReq("POST", "/api/auth/student/register/verify", {
            email: abandonEmail,
            usn: abandonUsn,
            code: realCode,
            name: "Naveen Kumar",
            dob: "2003-09-20",
            password: "MyPassword@123",
        });
        check(verifyRes.status === 201, "5. /verify succeeds with 201 Created");

        // Student stops here (abandoned sign-up). Later logs in via /student/login
        const loginRes = await apiReq("POST", "/api/auth/student/login", {
            identifier: abandonEmail,
            password: "MyPassword@123",
        });
        check(loginRes.status === 200, "5. Student logs in with their password");
        check(loginRes.data.needsOnboarding === true, "5. Login returns needsOnboarding: true");
        const loginToken = loginRes.data.token || loginRes.data.data?.token;
        const decoded = jwt.verify(loginToken, process.env.JWT_SECRET);
        check(decoded.purpose === "onboarding", "5. Issued token has purpose: 'onboarding'");

        // Token works on /onboarding/status
        const statusRes = await apiReq("GET", "/api/auth/onboarding/status", null, {
            Authorization: `Bearer ${loginToken}`,
        });
        check(statusRes.status === 200, "5. Onboarding token works on /onboarding/status");

        // Token rejected on /api/rentals
        const rentalsRes = await apiReq("GET", "/api/rentals", null, {
            Authorization: `Bearer ${loginToken}`,
        });
        check(rentalsRes.status === 401, "5. Onboarding token is rejected on /api/rentals with 401");

        // /start for same email returns generic 200 and sends no email
        let emailsSent = 0;
        const origSend = emailService.sendRawEmail;
        emailService.sendRawEmail = async () => { emailsSent++; return { success: true }; };
        const restartRes = await apiReq("POST", "/api/auth/student/register/start", {
            email: abandonEmail,
            usn: abandonUsn,
        });
        check(restartRes.status === 200, "5. /start for existing incomplete user returns generic 200");
        check(emailsSent === 0, "5. No email is sent to already-registered student");
        emailService.sendRawEmail = origSend;
    }

    // 6. Mock email service: Two simultaneous /start calls send at most one email
    {
        const raceEmail = "race.student@univ.edu";
        const raceUsn = "4MC23CB990";
        await CollegeStudent.create({
            name: "Race Student",
            email: raceEmail,
            usn: raceUsn,
            dob: "2003-08-15",
            active: true,
        });

        let sendCalls = 0;
        const origSend = emailService.sendRawEmail;
        emailService.sendRawEmail = async () => {
            sendCalls++;
            return { success: true };
        };

        const [r1, r2] = await Promise.all([
            apiReq("POST", "/api/auth/student/register/start", { email: raceEmail, usn: raceUsn }),
            apiReq("POST", "/api/auth/student/register/start", { email: raceEmail, usn: raceUsn }),
        ]);

        const statuses = [r1.status, r2.status].sort();
        check(statuses[0] === 200 && statuses[1] === 429, `6. Simultaneous /start: one 200 and one 429 [Got: ${statuses[0]}, ${statuses[1]}]`);
        check(sendCalls <= 1, `6. Two simultaneous /start calls sent at most one email [Sent: ${sendCalls}]`);
        emailService.sendRawEmail = origSend;
    }

    server.close();
    console.log("\n====================================================");
    console.log(`STAGE 3 PART B.3 RESULTS: ${passed} passed, ${failed} failed`);
    console.log("====================================================");
    await mongoose.disconnect();
    await mongod.stop();
    process.exit(failed ? 1 : 0);
})().catch((err) => {
    console.error("Test run crashed:", err);
    process.exit(1);
});
