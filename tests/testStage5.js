/**
 * Stage 5: Admin Management & Audit Log Test Suite.
 * Runs against mongodb-memory-server ONLY.
 * Run: node tests/testStage5.js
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
const AuditLog = require("../backend/models/AuditLog");
const OneTimeCode = require("../backend/models/OneTimeCode");
const OtpRateLimit = require("../backend/models/OtpRateLimit");
const emailService = require("../backend/services/emailService");
let lastDispatchedEmail = null;
emailService.sendRawEmail = async (opts) => {
    lastDispatchedEmail = opts;
    return { success: true, ok: true };
};

const adminRoutes = require("../backend/routes/adminRoutes");

let passed = 0;
let failed = 0;
const check = (cond, msg) => {
    if (cond) { passed++; console.log("  ✓ " + msg); }
    else { failed++; console.log("  ✗ " + msg); }
};

let server, port, baseUrl;

function makeToken(user) {
    return jwt.sign(
        { id: user._id, role: user.role, tokenVersion: user.tokenVersion || 1 },
        process.env.JWT_SECRET,
        { expiresIn: "1h" }
    );
}

async function requestJson(method, endpoint, token, body) {
    return new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : "";
        const headers = {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
        };
        if (token) {
            headers["Authorization"] = `Bearer ${token}`;
        }
        const req = http.request(baseUrl + endpoint, { method, headers }, (res) => {
            let data = "";
            res.on("data", (chunk) => (data += chunk));
            res.on("end", () => {
                let json = {};
                try { json = JSON.parse(data); } catch (e) { json = { raw: data }; }
                resolve({ status: res.statusCode, body: json });
            });
        });
        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
    });
}

(async () => {
    console.log("====================================================");
    console.log(" Stage 5: Admin Management & Audit Log Verification");
    console.log("====================================================");

    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await User.init();
    await AuditLog.init();
    await OneTimeCode.init();
    await OtpRateLimit.init();

    const app = express();
    app.use(express.json());
    app.use("/api/admin", adminRoutes);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    port = server.address().port;
    baseUrl = `http://127.0.0.1:${port}/api/admin`;

    try {
        console.log("\n[5.1] Role and Authorization Gate");
        // Seed users
        const adminUser = await User.create({
            name: "Super Admin",
            email: "admin@nexus.test",
            role: "admin",
            adminId: "ADM-001",
            accountStatus: "active",
            password: "AdminPassword123!",
            tokenVersion: 1,
        });

        const otherAdmin = await User.create({
            name: "Second Admin",
            email: "admin2@nexus.test",
            role: "admin",
            adminId: "ADM-002",
            accountStatus: "active",
            password: "AdminPassword123!",
            tokenVersion: 1,
        });

        const librarianUser = await User.create({
            name: "Librarian Dan",
            email: "dan@nexus.test",
            role: "librarian",
            librarianId: "LIB-001",
            accountStatus: "active",
            password: "LibrarianPassword123!",
            tokenVersion: 1,
        });

        const studentUser = await User.create({
            name: "Student Sam",
            email: "sam@nexus.test",
            role: "student",
            usn: "4MC23CB001",
            accountStatus: "active",
            password: "StudentPassword123!",
            tokenVersion: 1,
        });

        const adminToken = makeToken(adminUser);
        const librarianToken = makeToken(librarianUser);
        const studentToken = makeToken(studentUser);

        // Unauthorized requests
        const resNoToken = await requestJson("GET", "/users", null);
        check(resNoToken.status === 401, "Request without token returns 401");

        const resStudent = await requestJson("GET", "/users", studentToken);
        check(resStudent.status === 403, "Student token rejected with 403 Forbidden");

        const resLibrarian = await requestJson("GET", "/users", librarianToken);
        check(resLibrarian.status === 403, "Librarian token rejected with 403 Forbidden");

        const resAdmin = await requestJson("GET", "/users", adminToken);
        check(resAdmin.status === 200, "Admin token authorized (200 OK)");

        console.log("\n[5.2] GET /api/admin/users: Projection & Filtering");
        check(Array.isArray(resAdmin.body.users), "Returns array of users");
        check(resAdmin.body.total >= 4, "Total count reflects all registered users");

        // Verify strict safe projection
        const sample = resAdmin.body.users[0];
        check(sample.password === undefined, "Password field is NEVER returned");
        check(sample.tokenVersion === undefined, "tokenVersion is NEVER returned");
        check(sample._id && sample.email && sample.role, "Safe fields (_id, email, role) present");

        // Search filtering by USN
        const resSearchUsn = await requestJson("GET", "/users?q=4MC23CB001", adminToken);
        check(resSearchUsn.body.count === 1 && resSearchUsn.body.users[0].usn === "4MC23CB001", "Search by USN finds target student");

        // Search filtering by librarianId
        const resSearchLib = await requestJson("GET", "/users?q=LIB-001", adminToken);
        check(resSearchLib.body.count === 1 && resSearchLib.body.users[0].librarianId === "LIB-001", "Search by librarianId finds librarian");

        // Role filtering
        const resFilterRole = await requestJson("GET", "/users?role=admin", adminToken);
        check(resFilterRole.body.users.every(u => u.role === "admin"), "Filter by role=admin returns only admins");

        console.log("\n[5.3] PUT /api/admin/users/:id: Allowlist & Admin Immutability");
        // Safe update on student
        const resUpdateStudent = await requestJson("PUT", `/users/${studentUser._id}`, adminToken, {
            department: "Computer Science",
            year: "3",
            section: "A",
        });
        check(resUpdateStudent.status === 200, "Updating allowlisted fields on student succeeds (200)");
        check(resUpdateStudent.body.user.department === "Computer Science", "Updated field verified in response");

        // Reject non-allowlisted field
        const resBadKey = await requestJson("PUT", `/users/${studentUser._id}`, adminToken, {
            role: "admin",
        });
        check(resBadKey.status === 400 && resBadKey.body.message.includes("cannot be modified"), "Disallowed field (role) rejected with 400");

        // Reject modifying another admin
        const resEditAdmin = await requestJson("PUT", `/users/${otherAdmin._id}`, adminToken, {
            name: "Hacked Admin Name",
        });
        check(resEditAdmin.status === 403, "Modifying another admin rejected with 403");

        // Reject modifying self
        const resEditSelf = await requestJson("PUT", `/users/${adminUser._id}`, adminToken, {
            name: "Self Modified Name",
        });
        check(resEditSelf.status === 403, "Modifying self rejected with 403");

        console.log("\n[5.4] PUT /api/admin/users/:id/status: Suspension & tokenVersion Revocation");
        // Suspend student
        const resSuspend = await requestJson("PUT", `/users/${studentUser._id}/status`, adminToken, {
            status: "suspended",
        });
        check(resSuspend.status === 200, "Suspending student returns 200");

        const suspendedStudent = await User.findById(studentUser._id).select("+tokenVersion");
        check(suspendedStudent.accountStatus === "suspended", "Student accountStatus is 'suspended'");
        check(suspendedStudent.tokenVersion === 2, "tokenVersion incremented from 1 to 2 on suspension");

        // Reject suspending admin
        const resSuspendAdmin = await requestJson("PUT", `/users/${otherAdmin._id}/status`, adminToken, {
            status: "suspended",
        });
        check(resSuspendAdmin.status === 403, "Suspending an admin rejected with 403");

        // Reject suspending self
        const resSuspendSelf = await requestJson("PUT", `/users/${adminUser._id}/status`, adminToken, {
            status: "suspended",
        });
        check(resSuspendSelf.status === 403, "Suspending self rejected with 403");

        // Reactivate student
        const resReactivate = await requestJson("PUT", `/users/${studentUser._id}/status`, adminToken, {
            status: "active",
        });
        check(resReactivate.status === 200, "Reactivating student returns 200");

        console.log("\n[5.5] POST /api/admin/librarians: Librarian Creation & Setup Dispatch");
        // Collisions
        const resDupEmail = await requestJson("POST", "/librarians", adminToken, {
            name: "Librarian Two",
            email: "dan@nexus.test", // Collides with existing librarian
            librarianId: "LIB-002",
        });
        check(resDupEmail.status === 400, "Duplicate email rejected with 400");

        const resDupId = await requestJson("POST", "/librarians", adminToken, {
            name: "Librarian Two",
            email: "dan2@nexus.test",
            librarianId: "LIB-001", // Collides with existing LIB-001
        });
        check(resDupId.status === 400, "Duplicate librarianId rejected with 400");

        const resBadFormat = await requestJson("POST", "/librarians", adminToken, {
            name: "Librarian Two",
            email: "dan2@nexus.test",
            librarianId: "LIBRARIAN-99",
        });
        check(resBadFormat.status === 400, "Invalid librarianId format rejected with 400");

        // Valid creation
        const resCreateLib = await requestJson("POST", "/librarians", adminToken, {
            name: "Librarian Emma",
            email: "emma@nexus.test",
            librarianId: "LIB-002",
            department: "Central Archives",
        });
        check(resCreateLib.status === 201, "Valid librarian creation returns 201 Created");
        check(resCreateLib.body.librarian && resCreateLib.body.librarian.email === "emma@nexus.test", "Safe librarian document returned");
        check(resCreateLib.body.librarian.password === undefined, "Password NOT in creation response");

        const setupCode = await OneTimeCode.findOne({ email: "emma@nexus.test", purpose: "reset" });
        check(!!setupCode, "Setup OneTimeCode created for new librarian");
        check(setupCode.meta && setupCode.meta.kind === "setup", "Setup OneTimeCode has meta.kind=setup");

        console.log("\n[5.6] POST /api/admin/users/:id/send-reset: Reset Link Dispatch");
        // Dispatch to student
        const resSendResetStudent = await requestJson("POST", `/users/${studentUser._id}/send-reset`, adminToken, {});
        check(resSendResetStudent.status === 200, "Dispatching reset link to student returns 200");
        const studentResetCode = await OneTimeCode.findOne({ email: studentUser.email, purpose: "reset" });
        check(!!studentResetCode && studentResetCode.meta.kind === "setup", "Setup token generated for student");

        // Reject dispatching reset to admin
        const resSendResetAdmin = await requestJson("POST", `/users/${otherAdmin._id}/send-reset`, adminToken, {});
        check(resSendResetAdmin.status === 400, "Dispatching reset link to admin rejected with 400");

        console.log("\n[5.7] POST /api/admin/registration-locks/clear: Lock Clearing & Audit");
        // Lock an email first
        await OtpRateLimit.create({
            email: "locked@nexus.test",
            purpose: "register",
            isLocked: true,
            sendCount: 5,
            failedAttempts: 5,
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        });

        const resClearLock = await requestJson("POST", "/registration-locks/clear", adminToken, {
            email: "locked@nexus.test",
        });
        check(resClearLock.status === 200, "Clearing registration lock returns 200");
        const lockAfter = await OtpRateLimit.findOne({ email: "locked@nexus.test", purpose: "register" });
        check(!lockAfter, "OtpRateLimit record removed upon clear");

        console.log("\n[5.8] GET /api/admin/audit-logs: Audit Trail Verification");
        const resAudit = await requestJson("GET", "/audit-logs", adminToken);
        check(resAudit.status === 200, "GET /audit-logs returns 200");
        check(Array.isArray(resAudit.body.logs) && resAudit.body.logs.length >= 5, "Multiple audit log entries recorded");

        const actions = resAudit.body.logs.map(l => l.action);
        check(actions.includes("UPDATE_USER"), "Audit trail contains UPDATE_USER action");
        check(actions.includes("UPDATE_STATUS"), "Audit trail contains UPDATE_STATUS action");
        check(actions.includes("CREATE_LIBRARIAN"), "Audit trail contains CREATE_LIBRARIAN action");
        check(actions.includes("DISPATCH_PASSWORD_RESET"), "Audit trail contains DISPATCH_PASSWORD_RESET action");
        check(actions.includes("CLEAR_REGISTRATION_LOCK"), "Audit trail contains CLEAR_REGISTRATION_LOCK action");

        const firstLog = resAudit.body.logs[0];
        check(firstLog.actor && firstLog.actor._id, "Audit log populates actor details");

    } catch (err) {
        console.error("FATAL ERROR IN TEST SUITE:", err);
        failed++;
    } finally {
        if (server) server.close();
        await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log(`\nStage 5 Test Results: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exit(1);
})();
