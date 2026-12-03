// Suppress email sends in all test environments — must come before any require() of backend modules
process.env.RESEND_API_KEY = "";
process.env.RESEND_TEST_RECIPIENT = "";

const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
require("../backend/config/linuxCaseResolver");
const dotenv = require("dotenv");
dotenv.config({ path: path.resolve(__dirname, "../backend/.env") });
if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = require("crypto").randomBytes(32).toString("hex");
}

const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("../backend/models/user");
const CollegeStudent = require("../backend/models/collegeStudent");
const OneTimeCode = require("../backend/models/OneTimeCode");
const OtpRateLimit = require("../backend/models/OtpRateLimit");
const AuditLog = require("../backend/models/AuditLog");
const Notification = require("../backend/models/notification");
const { sha256, randomToken, randomOtp, maskEmail, maskUsn } = require("../backend/utils/secure");
const generateToken = require("../backend/utils/generateToken");
const { protect } = require("../backend/middleware/authMiddleware");

async function runStage1Tests() {
    console.log("\n====================================================");
    console.log("STAGE 1 TEST SUITE: Models, TokenVersion, Security");
    console.log("====================================================\n");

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

    // 1. Test generateToken with user
    const mockUser = {
        _id: new mongoose.Types.ObjectId(),
        role: "student",
        tokenVersion: 0
    };
    const token = generateToken(mockUser);
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    assert(decoded.id === String(mockUser._id), "Token encodes user ID");
    assert(decoded.role === "student", "Token encodes role");
    assert(decoded.tokenVersion === 0, "Token encodes tokenVersion: 0");

    // 2. Test generateToken with incremented tokenVersion
    const mockAdmin = {
        _id: new mongoose.Types.ObjectId(),
        role: "admin",
        tokenVersion: 3
    };
    const adminToken = generateToken(mockAdmin);
    const decodedAdmin = jwt.verify(adminToken, process.env.JWT_SECRET);
    assert(decodedAdmin.tokenVersion === 3, "Token encodes tokenVersion: 3");

    // 3. Test generateToken throws if user is missing
    let threwOnNull = false;
    try {
        generateToken(null);
    } catch (e) {
        threwOnNull = true;
    }
    assert(threwOnNull, "generateToken throws when passed null/undefined");

    // 4. Test utils/secure.js helpers
    assert(sha256("test") === "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "sha256 matches expected hex digest");
    assert(randomToken().length === 64, "randomToken produces 64 hex characters (32 bytes)");
    const otp = randomOtp();
    assert(/^\d{6}$/.test(otp), `randomOtp produces a 6-digit numeric string: ${otp}`);
    assert(maskEmail("shreyaa89722@gmail.com") === "shre***@gmail.com", "maskEmail matches: shre***@gmail.com");
    assert(maskUsn("4MC23CB049") === "4MC**CB049", "maskUsn matches: 4MC**CB049");

    // 5. Connect to MongoDB to test Mongoose models and protect middleware
    const { MongoMemoryServer } = require("mongodb-memory-server");
    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    console.log(`[TestStage1] In-Memory Mongo: ${mongoose.connection.host}, DB Name: ${mongoose.connection.name}`);

    try {
        // Clean test documents
        const testEmail = `stage1.test.${Date.now()}@college.edu`;
        const testUsn = `STG1${String(Date.now()).slice(-6)}`;

        // Test User model defaults
        const user = await User.create({
            name: "Stage1 Tester",
            email: testEmail,
            usn: testUsn,
            password: "TestPassword#2026",
            role: "student",
            registrationCompleted: true
        });

        assert(user.tokenVersion === 0, "New User document gets default tokenVersion: 0");
        assert(user.accountStatus === "active", "New User document gets default accountStatus: 'active'");

        // Test protect with active user and matching tokenVersion
        const userToken = generateToken(user);
        let protectPassed = false;
        const mockReq = { headers: { authorization: `Bearer ${userToken}` } };
        const mockRes = { status(c) { this.statusCode = c; return this; } };
        await protect(mockReq, mockRes, () => { protectPassed = true; });
        assert(protectPassed && mockReq.user._id.equals(user._id), "protect authorizes active user with matching tokenVersion");

        // Test legacy token without tokenVersion claim on user with tokenVersion: 0
        const legacyToken = jwt.sign({ id: String(user._id), role: "student" }, process.env.JWT_SECRET);
        let legacyPassed = false;
        const legacyReq = { headers: { authorization: `Bearer ${legacyToken}` } };
        await protect(legacyReq, mockRes, () => { legacyPassed = true; });
        assert(legacyPassed, "protect accepts legacy token (missing tokenVersion claim) when user tokenVersion is 0");

        // Test token rejection after tokenVersion increment
        await User.updateOne({ _id: user._id }, { $inc: { tokenVersion: 1 } });
        let rejectedOnMismatch = false;
        await protect(mockReq, mockRes, (err) => {
            if (err && err.message.includes("Session expired")) {
                rejectedOnMismatch = true;
            }
        });
        assert(rejectedOnMismatch, "protect rejects token when user.tokenVersion is incremented");

        // Fresh login after increment gets valid token
        const freshUser = await User.findById(user._id);
        const freshToken = generateToken(freshUser);
        let freshPassed = false;
        const freshReq = { headers: { authorization: `Bearer ${freshToken}` } };
        await protect(freshReq, mockRes, (err) => {
            if (err) console.error("DEBUG freshToken error:", err.message);
            if (!err) freshPassed = true;
        });
        assert(freshPassed, "Fresh token issued after tokenVersion increment is accepted");

        // Test rejection when accountStatus is suspended
        await User.updateOne({ _id: user._id }, { $set: { accountStatus: "suspended" } });
        let rejectedOnSuspension = false;
        await protect(freshReq, mockRes, (err) => {
            if (err && err.message.includes("suspended")) {
                rejectedOnSuspension = true;
            }
        });
        assert(rejectedOnSuspension, "protect rejects requests when accountStatus is 'suspended'");

        // Test CollegeStudent claimedBy and claimedAt fields
        const rosterDoc = new CollegeStudent({
            email: testEmail,
            name: "Stage1 Tester",
            usn: testUsn,
            claimedBy: user._id,
            claimedAt: new Date()
        });
        assert(rosterDoc.claimedBy && rosterDoc.claimedAt, "CollegeStudent model accepts claimedBy and claimedAt fields");

        // Test OtpRateLimit TTL index configuration
        const rateIndexes = OtpRateLimit.schema.indexes();
        const hasCompound = rateIndexes.some(([idx]) => idx.email === 1 && idx.purpose === 1);
        assert(hasCompound, "OtpRateLimit has compound unique index on { email: 1, purpose: 1 }");

        // Test OneTimeCode TTL index configuration
        const otcFields = OneTimeCode.schema.paths;
        assert(otcFields.expiresAt.options.expires === 0, "OneTimeCode has TTL index with expires: 0");

        // Test Notification partial unique index on idempotencyKey
        await Notification.init();
        const n1 = await Notification.create({
            userEmail: "test1@univ.edu",
            type: "general",
            title: "Notice 1",
            subject: "Notice 1"
        });
        const n2 = await Notification.create({
            userEmail: "test2@univ.edu",
            type: "general",
            title: "Notice 2",
            subject: "Notice 2",
            idempotencyKey: null
        });
        const n3 = await Notification.create({
            userEmail: "test3@univ.edu",
            type: "general",
            title: "Notice 3",
            subject: "Notice 3"
        });
        assert(n1._id && n2._id && n3._id, "Three notifications without an idempotencyKey created successfully (no E11000)");

        const nKeyA = await Notification.create({
            userEmail: "test4@univ.edu",
            type: "general",
            title: "Key A",
            subject: "Notice A",
            idempotencyKey: "key_alpha"
        });
        const nKeyB = await Notification.create({
            userEmail: "test5@univ.edu",
            type: "general",
            title: "Key B",
            subject: "Notice B",
            idempotencyKey: "key_beta"
        });
        assert(nKeyA._id && nKeyB._id, "Two notifications with different idempotency keys created successfully");

        let dupKeyRejected = false;
        try {
            await Notification.create({
                userEmail: "test6@univ.edu",
                type: "general",
                title: "Key Dup",
                subject: "Notice Dup",
                idempotencyKey: "key_alpha"
            });
        } catch (err) {
            if (err.code === 11000) dupKeyRejected = true;
        }
        assert(dupKeyRejected, "Duplicate non-null idempotencyKey rejected with E11000");

        // Cleanup
        await User.deleteOne({ _id: user._id });

    } finally {
        await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log("\n====================================================");
    console.log(`Stage 1 Results: ${passed} passed, ${failed} failed.`);
    console.log("====================================================\n");
    process.exit(failed > 0 ? 1 : 0);
}

runStage1Tests().catch((err) => {
    console.error("Test execution caught error:", err);
    process.exit(1);
});
