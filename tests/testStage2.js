// Suppress email sends in all test environments — must come before any require() of backend modules
process.env.RESEND_API_KEY = "";
process.env.RESEND_TEST_RECIPIENT = "";

const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
require("../backend/config/linuxCaseResolver");

// Strict test environment variables (no external dependencies, safe random JWT_SECRET)
process.env.JWT_SECRET = "test-jwt-secret-very-long-at-least-32-chars-for-testing-stage2";
process.env.NODE_ENV = "test";

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const bcrypt = require("bcryptjs");

const User = require("../backend/models/user");
const authRoutes = require("../backend/routes/authroutes");

async function runStage2Tests() {
    console.log("====================================================");
    console.log("STAGE 2 SUITE: Role-Based Authentication & Hardening");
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
        // 1. Spin up ephemeral in-memory MongoDB
        mongod = await MongoMemoryServer.create();
        const memUri = mongod.getUri();
        await mongoose.connect(memUri);
        console.log(`Connected to in-memory MongoDB: ${mongoose.connection.host}/${mongoose.connection.name}`);

        // 2. Setup Express app
        const app = express();
        app.set("trust proxy", true);
        app.use(express.json());
        app.use("/api/auth", authRoutes);

        // Simple error handler matching express behavior
        app.use((err, req, res, next) => {
            const statusCode = res.statusCode && res.statusCode !== 200 ? res.statusCode : 500;
            res.status(statusCode).json({ success: false, message: err.message });
        });

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, resolve));
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}/api/auth`;

        // Helper fetch with simulated client IP
        async function apiPost(endpoint, body, ip = "10.0.0.1") {
            const res = await fetch(`${baseUrl}${endpoint}`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Forwarded-For": ip,
                },
                body: JSON.stringify(body),
            });
            const data = await res.json().catch(() => ({}));
            return { status: res.status, ok: res.ok, data };
        }

        // 3. Seed test users in memory (plain passwords get hashed by User pre-save hook)
        console.log("\n--- Seeding In-Memory Test Accounts ---");
        const student = await User.create({
            name: "Alice Student",
            email: "alice.student@univ.edu",
            usn: "CS2026-042",
            role: "student",
            password: "StudentPass@2026",
            accountStatus: "active",
            tokenVersion: 0,
            registrationCompleted: true,
        });

        const suspendedStudent = await User.create({
            name: "Bob Suspended",
            email: "bob.suspended@univ.edu",
            usn: "CS2026-099",
            role: "student",
            password: "StudentPass@2026",
            accountStatus: "suspended",
            tokenVersion: 0,
            registrationCompleted: true,
        });

        const librarian = await User.create({
            name: "Carol Librarian",
            email: "carol.lib@univ.edu",
            librarianId: "LIB-001",
            role: "librarian",
            password: "LibSecretPass@2026",
            accountStatus: "active",
            tokenVersion: 0,
        });

        const suspendedLibrarian = await User.create({
            name: "Dan Suspended Lib",
            email: "dan.lib@univ.edu",
            librarianId: "LIB-002",
            role: "librarian",
            password: "LibSecretPass@2026",
            accountStatus: "suspended",
            tokenVersion: 0,
        });

        const admin = await User.create({
            name: "Eve Admin",
            email: "eve.admin@univ.edu",
            adminId: "ADMIN-001",
            role: "admin",
            password: "AdminSecretPass@2026",
            accountStatus: "active",
            tokenVersion: 0,
        });

        const suspendedAdmin = await User.create({
            name: "Frank Suspended Admin",
            email: "frank.admin@univ.edu",
            adminId: "ADMIN-002",
            role: "admin",
            password: "AdminSecretPass@2026",
            accountStatus: "suspended",
            tokenVersion: 0,
        });

        console.log("Seeded 6 isolated test accounts into in-memory Mongo.");

        // ==========================================
        // TEST 1: Role-specific logins with valid credentials
        // ==========================================
        console.log("\n--- TEST 1: Role-Specific Login Routes ---");
        const ip1 = "10.0.1.1";
        const adminRes = await apiPost("/admin/login", {
            email: "eve.admin@univ.edu",
            adminId: "ADMIN-001",
            password: "AdminSecretPass@2026",
        }, ip1);
        assert(adminRes.status === 200, "Admin login succeeds with 200 OK");
        assert(adminRes.data.success === true && adminRes.data.data.role === "admin", "Admin login returns role: admin");
        assert(typeof adminRes.data.data.token === "string", "Admin login issues JWT token");

        const libRes = await apiPost("/librarian/login", {
            email: "carol.lib@univ.edu",
            librarianId: "LIB-001",
            password: "LibSecretPass@2026",
        }, ip1);
        assert(libRes.status === 200, "Librarian login succeeds with 200 OK");
        assert(libRes.data.success === true && libRes.data.data.role === "librarian", "Librarian login returns role: librarian");
        assert(typeof libRes.data.data.token === "string", "Librarian login issues JWT token");

        const studentRes = await apiPost("/student/login", {
            email: "alice.student@univ.edu",
            password: "StudentPass@2026",
        }, ip1);
        assert(studentRes.status === 200, "Student login succeeds with 200 OK (by email)");
        assert(studentRes.data.success === true && studentRes.data.data.role === "student", "Student login returns role: student");

        const studentUsnRes = await apiPost("/student/login", {
            usn: "CS2026-042",
            password: "StudentPass@2026",
        }, ip1);
        assert(studentUsnRes.status === 200, "Student login succeeds with 200 OK (by USN)");

        // ==========================================
        // TEST 2: Cross-role boundary enforcement
        // ==========================================
        console.log("\n--- TEST 2: Cross-Role Boundary Protection ---");
        const ip2 = "10.0.2.1";
        const studentOnAdmin = await apiPost("/admin/login", {
            email: "alice.student@univ.edu",
            adminId: "ADMIN-001",
            password: "StudentPass@2026",
        }, ip2);
        assert(studentOnAdmin.status === 401 && studentOnAdmin.data.message === "Invalid credentials",
            "Student account rejected on /admin/login with 401 'Invalid credentials'");

        const studentOnLib = await apiPost("/librarian/login", {
            email: "alice.student@univ.edu",
            librarianId: "LIB-001",
            password: "StudentPass@2026",
        }, ip2);
        assert(studentOnLib.status === 401 && studentOnLib.data.message === "Invalid credentials",
            "Student account rejected on /librarian/login with 401 'Invalid credentials'");

        const adminOnStudent = await apiPost("/student/login", {
            email: "eve.admin@univ.edu",
            password: "AdminSecretPass@2026",
        }, ip2);
        assert(adminOnStudent.status === 401 && adminOnStudent.data.message === "Invalid credentials",
            "Admin account rejected on /student/login with 401 'Invalid credentials'");

        // ==========================================
        // TEST 3: Staff ID exact matching (Condition 2)
        // ==========================================
        console.log("\n--- TEST 3: Staff ID Exact Matching (Condition 2) ---");
        const ip3 = "10.0.3.1";
        const libWrongId = await apiPost("/librarian/login", {
            email: "carol.lib@univ.edu",
            librarianId: "LIB-999",
            password: "LibSecretPass@2026",
        }, ip3);
        assert(libWrongId.status === 401 && libWrongId.data.message === "Invalid credentials",
            "Librarian rejected on wrong librarianId with 401 'Invalid credentials'");

        const adminWrongId = await apiPost("/admin/login", {
            email: "eve.admin@univ.edu",
            adminId: "ADMIN-999",
            password: "AdminSecretPass@2026",
        }, ip3);
        assert(adminWrongId.status === 401 && adminWrongId.data.message === "Invalid credentials",
            "Admin rejected on wrong adminId with 401 'Invalid credentials'");

        // Trim & uppercase check
        const adminTrimId = await apiPost("/admin/login", {
            email: "eve.admin@univ.edu",
            adminId: "  admin-001  ",
            password: "AdminSecretPass@2026",
        }, ip3);
        assert(adminTrimId.status === 200, "Admin accepted with trimmed & uppercased staff ID");

        // ==========================================
        // TEST 4: Timing attack & non-existent user handling (Condition 1 & 3)
        // ==========================================
        console.log("\n--- TEST 4: Timing-Safe Invalid Credentials (Condition 1 & 3) ---");
        const ip4 = "10.0.4.1";
        const nonExistent = await apiPost("/student/login", {
            email: "ghost@univ.edu",
            password: "WrongPassword123!",
        }, ip4);
        assert(nonExistent.status === 401 && nonExistent.data.message === "Invalid credentials",
            "Non-existent user returns 401 'Invalid credentials' via dummy bcrypt hash");

        const wrongPassword = await apiPost("/student/login", {
            email: "alice.student@univ.edu",
            password: "WrongPassword123!",
        }, ip4);
        assert(wrongPassword.status === 401 && wrongPassword.data.message === "Invalid credentials",
            "Wrong password on real user returns 401 'Invalid credentials'");

        // ==========================================
        // TEST 5: Suspended account disclosure policy (Condition 3)
        // ==========================================
        console.log("\n--- TEST 5: Suspended Account Security (Condition 3) ---");
        const ip5 = "10.0.5.1";
        // Wrong password on suspended account MUST NOT reveal suspended status
        const suspWrongPw = await apiPost("/student/login", {
            email: "bob.suspended@univ.edu",
            password: "WrongPassword123!",
        }, ip5);
        assert(suspWrongPw.status === 401 && suspWrongPw.data.message === "Invalid credentials",
            "Suspended account with wrong password returns generic 401 'Invalid credentials'");

        // Correct password on suspended account reveals suspension
        const suspRightPw = await apiPost("/student/login", {
            email: "bob.suspended@univ.edu",
            password: "StudentPass@2026",
        }, ip5);
        assert(suspRightPw.status === 403 && suspRightPw.data.message.includes("suspended"),
            "Suspended student with CORRECT password reveals 403 suspended message");

        const suspLibRightPw = await apiPost("/librarian/login", {
            email: "dan.lib@univ.edu",
            librarianId: "LIB-002",
            password: "LibSecretPass@2026",
        }, ip5);
        assert(suspLibRightPw.status === 403 && suspLibRightPw.data.message.includes("suspended"),
            "Suspended librarian with CORRECT credentials reveals 403 suspended message");

        const suspAdminRightPw = await apiPost("/admin/login", {
            email: "frank.admin@univ.edu",
            adminId: "ADMIN-002",
            password: "AdminSecretPass@2026",
        }, ip5);
        assert(suspAdminRightPw.status === 403 && suspAdminRightPw.data.message.includes("suspended"),
            "Suspended admin with CORRECT credentials reveals 403 suspended message");

        // ==========================================
        // TEST 6: Retired endpoint /api/auth/role-login returns 410 Gone
        // ==========================================
        console.log("\n--- TEST 6: Retired /role-login Endpoint ---");
        const ip6 = "10.0.6.1";
        const roleLoginRes = await apiPost("/role-login", {
            email: "eve.admin@univ.edu",
            identifier: "ADMIN-001",
            password: "AdminSecretPass@2026",
            role: "admin",
        }, ip6);
        assert(roleLoginRes.status === 410, "POST /api/auth/role-login returns HTTP 410 Gone");
        assert(roleLoginRes.data.message.includes("retired"), "Role-login response explains endpoint is retired");

        // ==========================================
        // TEST 7: Legacy /api/auth/login restricted to students
        // ==========================================
        console.log("\n--- TEST 7: Legacy /api/auth/login Restricted to Students ---");
        const ip7 = "10.0.7.1";
        const legacyStudent = await apiPost("/login", {
            identifier: "alice.student@univ.edu",
            password: "StudentPass@2026",
        }, ip7);
        assert(legacyStudent.status === 200, "Legacy /login allows student with 200 OK");

        const legacyAdmin = await apiPost("/login", {
            identifier: "eve.admin@univ.edu",
            password: "AdminSecretPass@2026",
        }, ip7);
        assert(legacyAdmin.status === 401 && legacyAdmin.data.message === "Invalid credentials",
            "Legacy /login rejects admin account with 401 'Invalid credentials'");

        const legacyLib = await apiPost("/login", {
            identifier: "carol.lib@univ.edu",
            password: "LibSecretPass@2026",
        }, ip7);
        assert(legacyLib.status === 401 && legacyLib.data.message === "Invalid credentials",
            "Legacy /login rejects librarian account with 401 'Invalid credentials'");

        // ==========================================
        // TEST 8: Dual-Key Rate Limiting (10 allowed, 11th returns 429)
        // ==========================================
        console.log("\n--- TEST 8: Dual-Key Rate Limiter (11th Attempt -> 429) ---");
        const bruteEmail = "target.student@univ.edu";
        const bruteIp = "10.0.99.1";
        let got429 = false;

        for (let attempt = 1; attempt <= 11; attempt++) {
            const res = await apiPost("/student/login", {
                email: bruteEmail,
                password: "BadPassword!",
            }, bruteIp);
            if (attempt <= 10) {
                assert(res.status === 401, `Attempt ${attempt}/10 rejected with 401`);
            } else if (attempt === 11) {
                if (res.status === 429) got429 = true;
                assert(res.status === 429, `Attempt 11/11 triggers HTTP 429 (Too Many Requests)`);
            }
        }
        assert(got429, "Rate limiter successfully blocked 11th attempt with HTTP 429");

    } finally {
        if (server) server.close();
        if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log("\n====================================================");
    console.log(`STAGE 2 RESULTS: ${passed} passed, ${failed} failed`);
    console.log("====================================================\n");

    if (failed > 0) {
        process.exit(1);
    }
}

runStage2Tests().catch((err) => {
    console.error("Test error:", err);
    process.exit(1);
});
