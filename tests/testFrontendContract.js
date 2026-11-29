/**
 * Test Frontend Contract
 * Validates that frontend/js/authRequests.js constructs payloads matching
 * the exact backend API contracts.
 */
const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
require("../backend/config/linuxCaseResolver");

process.env.JWT_SECRET = "frontend-contract-test-secret-at-least-32-chars-long";
process.env.NODE_ENV = "test";
process.env.REGISTER_START_MIN_MS = "10";

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

// Disable background email sends
const emailService = require("../backend/services/emailService");
emailService.sendRawEmail = async () => ({ success: true, ok: true });
const emailEventService = require("../backend/services/emailEventService");
emailEventService.onUserRegistered = async () => {};
emailEventService.onUserLogin = async () => {};

const User = require("../backend/models/user");
const CollegeStudent = require("../backend/models/collegeStudent");
const OneTimeCode = require("../backend/models/OneTimeCode");
const OtpRateLimit = require("../backend/models/OtpRateLimit");
const GoogleChallenge = require("../backend/models/googleChallenge");
const authRoutes = require("../backend/routes/authroutes");
let AuthRequests;

async function runFrontendContractTests() {
    AuthRequests = (await import("../frontend/js/authRequests.js")).default;

    console.log("\n====================================================");
    console.log("FRONTEND CONTRACT TEST SUITE");
    console.log("====================================================\n");

    let mongod, server, baseUrl;
    let passed = 0, failed = 0;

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

        const app = express();
        app.use(express.json());
        app.use("/api/auth", authRoutes);

        server = http.createServer(app);
        await new Promise(r => server.listen(0, r));
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;

        async function post(endpoint, payload, headers = {}) {
            const res = await fetch(`${baseUrl}${endpoint}`, {
                method: "POST",
                headers: { "Content-Type": "application/json", ...headers },
                body: payload ? JSON.stringify(payload) : undefined,
            });
            const data = await res.json().catch(() => ({}));
            return { status: res.status, data };
        }

        async function get(endpoint, headers = {}) {
            const res = await fetch(`${baseUrl}${endpoint}`, {
                method: "GET",
                headers,
            });
            const data = await res.json().catch(() => ({}));
            return { status: res.status, data };
        }

        // Seed users & roster
        const student = await User.create({
            name: "Frontend Contract Student",
            email: "contract.student@college.edu",
            usn: "4MC23CB101",
            dob: "2003-05-15",
            password: "StudentPass#2026",
            role: "student",
            registrationCompleted: true,
        });

        await CollegeStudent.create({
            name: "Frontend Contract Student",
            email: "contract.student@college.edu",
            usn: "4MC23CB101",
            active: true,
        });

        const librarian = await User.create({
            name: "Contract Librarian",
            email: "librarian@college.edu",
            librarianId: "LIB-999",
            password: "LibrarianPass#2026",
            role: "librarian",
            registrationCompleted: true,
        });

        const admin = await User.create({
            name: "Contract Admin",
            email: "admin@college.edu",
            adminId: "ADM-999",
            password: "AdminPass#2026",
            role: "admin",
            registrationCompleted: true,
        });

        await CollegeStudent.create({
            name: "Roster Candidate",
            email: "roster.candidate@college.edu",
            usn: "4MC23CB102",
            active: true,
        });

        // 1. Student Login Contract
        const studentLoginPayload = AuthRequests.buildStudentLoginPayload("contract.student@college.edu", "StudentPass#2026");
        assert(studentLoginPayload.email === "contract.student@college.edu" && studentLoginPayload.password === "StudentPass#2026", "AuthRequests.buildStudentLoginPayload normalizes inputs");
        const resLogin = await post(AuthRequests.ENDPOINTS.STUDENT_LOGIN, studentLoginPayload);
        assert(resLogin.status === 200 && resLogin.data.data && resLogin.data.data.token && resLogin.data.data.role === "student", "POST STUDENT_LOGIN succeeds with contract payload");

        // 2. Student Registration Start Contract
        const startPayload = AuthRequests.buildRegisterStartPayload("roster.candidate@college.edu", "4mc23cb102");
        assert(startPayload.usn === "4MC23CB102", "AuthRequests.buildRegisterStartPayload uppercases USN");
        const resStart = await post(AuthRequests.ENDPOINTS.STUDENT_REGISTER_START, startPayload);
        assert(resStart.status === 200 && resStart.data.success, "POST STUDENT_REGISTER_START succeeds with contract payload");

        // Retrieve generated OTC for verification
        const codeDoc = await OneTimeCode.findOne({ email: "roster.candidate@college.edu", purpose: "register" });
        assert(!!codeDoc, "OneTimeCode was created for student registration");

        // 3. Student Registration Verify Contract
        const testCode = "123456";
        const testHash = crypto.createHash("sha256").update(testCode).digest("hex");
        await OneTimeCode.updateOne({ _id: codeDoc._id }, { codeHash: testHash, attempts: 0 });

        const verifyPayload = AuthRequests.buildRegisterVerifyPayload({
            email: "roster.candidate@college.edu",
            usn: "4MC23CB102",
            code: testCode,
            name: "Roster Candidate",
            dob: "2003-08-20",
            password: "CandidatePass#2026",
        });
        const resVerify = await post(AuthRequests.ENDPOINTS.STUDENT_REGISTER_VERIFY, verifyPayload);
        const onboardingToken = resVerify.data.data?.token || resVerify.data.onboardingToken;
        assert(resVerify.status === 201 && !!onboardingToken, "POST STUDENT_REGISTER_VERIFY returns onboardingToken with contract payload");

        // 4. Student Registration Complete Contract (register-step2)
        const completePayload = AuthRequests.buildRegisterCompletePayload("Candidate Reader", "Passionate about literature", {
            0: ["a"], 1: ["c"], 2: ["a"], 3: ["b"], 4: ["a"], 5: ["d"]
        });
        const resComplete = await post(AuthRequests.ENDPOINTS.STUDENT_REGISTER_COMPLETE, completePayload, {
            Authorization: `Bearer ${onboardingToken}`,
        });
        const sessionToken = resComplete.data.data?.token || resComplete.data.token;
        assert(resComplete.status === 200 && !!sessionToken, "POST STUDENT_REGISTER_COMPLETE succeeds with contract payload and onboarding bearer");

        // 5. Student Forgot Password & Reset Contract
        const forgotPayload = AuthRequests.buildStudentForgotPasswordPayload("contract.student@college.edu");
        const resForgot = await post(AuthRequests.ENDPOINTS.STUDENT_FORGOT_PASSWORD, forgotPayload);
        assert(resForgot.status === 200 && resForgot.data.success, "POST STUDENT_FORGOT_PASSWORD succeeds with contract payload");

        const fpCodeDoc = await OneTimeCode.findOne({ email: "contract.student@college.edu", purpose: "reset" });
        await OneTimeCode.updateOne({ _id: fpCodeDoc._id }, { codeHash: testHash, attempts: 0 });

        const resetPayload = AuthRequests.buildStudentResetPasswordPayload("contract.student@college.edu", testCode, "UpdatedStudentPass#2026");
        const resReset = await post(AuthRequests.ENDPOINTS.STUDENT_RESET_PASSWORD, resetPayload);
        assert(resReset.status === 200 && resReset.data.success, "POST STUDENT_RESET_PASSWORD succeeds with contract payload");

        // Verify login with new password
        const resLoginAfterReset = await post(AuthRequests.ENDPOINTS.STUDENT_LOGIN, AuthRequests.buildStudentLoginPayload("contract.student@college.edu", "UpdatedStudentPass#2026"));
        assert(resLoginAfterReset.status === 200 && resLoginAfterReset.data.data.token, "Student logs in with reset password");

        // 6. Librarian Login Contract
        const libPayload = AuthRequests.buildLibrarianLoginPayload("librarian@college.edu", "LIB-999", "LibrarianPass#2026");
        assert(libPayload.librarianId === "LIB-999" && !libPayload.adminId, "Librarian login payload excludes adminId");
        const resLib = await post(AuthRequests.ENDPOINTS.LIBRARIAN_LOGIN, libPayload);
        assert(resLib.status === 200 && resLib.data.data.role === "librarian", "POST LIBRARIAN_LOGIN succeeds with contract payload");

        // 7. Admin Login Contract
        const admPayload = AuthRequests.buildAdminLoginPayload("admin@college.edu", "ADM-999", "AdminPass#2026");
        assert(admPayload.adminId === "ADM-999" && !admPayload.librarianId, "Admin login payload excludes librarianId");
        const resAdm = await post(AuthRequests.ENDPOINTS.ADMIN_LOGIN, admPayload);
        assert(resAdm.status === 200 && resAdm.data.data.role === "admin", "POST ADMIN_LOGIN succeeds with contract payload");

        // 8. Set-Password Contract (Staff invite/reset token)
        const staffRawToken = crypto.randomBytes(32).toString("hex");
        const staffTokenHash = crypto.createHash("sha256").update(staffRawToken).digest("hex");
        await OneTimeCode.create({
            purpose: "reset",
            email: "librarian@college.edu",
            codeHash: staffTokenHash,
            meta: { kind: "setup", userId: librarian._id },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 3600000),
        });

        const setPwPayload = AuthRequests.buildSetPasswordPayload(staffRawToken, "NewStaffPassword#2026");
        const resSetPw = await post(AuthRequests.ENDPOINTS.SET_PASSWORD, setPwPayload);
        assert(resSetPw.status === 200 && resSetPw.data.success, "POST SET_PASSWORD succeeds with contract payload");

        // 9. Google Auth & Number Confirmation Contract
        const googleAuthPayload = AuthRequests.buildGoogleAuthPayload("mock-google-token:contract.student@college.edu:gid-12345:Frontend Contract Student");
        const resGoogleStart = await post(AuthRequests.ENDPOINTS.STUDENT_GOOGLE, googleAuthPayload);
        assert(resGoogleStart.status === 200 && !!resGoogleStart.data.challengeId, "POST STUDENT_GOOGLE initiates challenge");

        const { challengeId, secret, displayedNumber } = resGoogleStart.data;
        const confirmNumberPayload = AuthRequests.buildGoogleConfirmNumberPayload(challengeId, secret, displayedNumber);
        assert(confirmNumberPayload.selectedNumber === displayedNumber, "Confirm number payload casts number to integer");
        const resConfirmNum = await post(AuthRequests.ENDPOINTS.STUDENT_GOOGLE_CONFIRM, confirmNumberPayload);
        const googleSessionToken = resConfirmNum.data.token || resConfirmNum.data.data?.token;
        assert(resConfirmNum.status === 200 && !!googleSessionToken, "POST STUDENT_GOOGLE_CONFIRM succeeds with contract payload");

        // 10. Verify Retired Endpoints return 410 Gone
        const resOldGoogle = await post("/api/auth/google", { credential: "xyz" });
        assert(resOldGoogle.status === 410, "Retired POST /api/auth/google returns 410 Gone");

        const resOldPoll = await get("/api/auth/google/poll-status");
        assert(resOldPoll.status === 410, "Retired GET /api/auth/google/poll-status returns 410 Gone");

        const resOldForgot = await post("/api/auth/forgot-password", { email: "xyz@test.com" });
        assert(resOldForgot.status === 410, "Retired POST /api/auth/forgot-password returns 410 Gone");

        const resOldReset = await post("/api/auth/reset-password", { token: "xyz", newPassword: "abc" });
        assert(resOldReset.status === 410, "Retired POST /api/auth/reset-password returns 410 Gone");

    } finally {
        if (server) server.close();
        await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log("\n====================================================");
    console.log(`Frontend Contract Results: ${passed} passed, ${failed} failed.`);
    console.log("====================================================\n");
    process.exit(failed > 0 ? 1 : 0);
}

runFrontendContractTests().catch((err) => {
    console.error("Test execution caught error:", err);
    process.exit(1);
});
