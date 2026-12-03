const asyncHandler = require("express-async-handler");
const crypto = require("crypto");
const User = require("../models/user");
const CollegeStudent = require("../models/collegeStudent");
const OneTimeCode = require("../models/OneTimeCode");
const generateToken = require("../utils/generateToken");
const { generateOnboardingToken } = generateToken;
const { sha256 } = require("../utils/secure");
const otpGuard = require("../services/otpGuard");
const { claimRosterRow, releaseRosterClaim } = require("../services/rosterClaimService");
const {
    normalizeUsn,
    sanitizeDisplayName,
    compareNames,
    normalizeDob,
    compareDobs,
} = require("../utils/authIdentityUtils");

const GENERIC_START_SUCCESS =
    "If the submitted email and USN match college records, a verification code has been sent.";
const VERIFY_FAIL_MESSAGE = "Invalid or expired verification code.";
// Every /start response takes at least this long, so timing does not reveal eligibility.
function getStartMinMs() {
    return Number(process.env.REGISTER_START_MIN_MS || 1500);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function padTo(startedAt, minMs) {
    const elapsed = Date.now() - startedAt;
    const left = minMs - elapsed;
    if (left > 0) {
        await sleep(left);
    } else if (elapsed > minMs) {
        console.warn(`[TimingNotice] Operation duration (${elapsed}ms) exceeded timing floor (${minMs}ms)`);
    }
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function safeEqualHex(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const ba = Buffer.from(a, "hex");
    const bb = Buffer.from(b, "hex");
    return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Sends the code. Never rejects: on failure it logs and gives the send back,
 * so the student can ask again. The code itself is never logged.
 */
function sendCodeEmail({ email, name, code }) {
    return (async () => {
        try {
            const { sendRawEmail } = require("../services/emailService");
            const result = await sendRawEmail({
                to: email,
                subject: "Your BookNexus registration code",
                html:
                    `<p>Hello ${escapeHtml(name || "student")},</p>` +
                    `<p>Your verification code is <strong>${code}</strong>. It expires in 10 minutes.</p>` +
                    `<p>If you did not request this, you can ignore this email.</p>`,
            });
            // Adapt to your emailService: treat an explicit failure result as an error.
            if (result && (result.success === false || result.ok === false)) {
                throw new Error(result.error || result.message || "send failed");
            }
        } catch (err) {
            console.warn("[RegisterStart] email delivery failed:", err.message);
            await otpGuard.releaseSend(email).catch(() => {});
        }
    })();
}

// @route  POST /api/auth/student/register/start
const studentRegisterStart = asyncHandler(async (req, res) => {
    const startedAt = Date.now();
    const email = String((req.body && req.body.email) || "").trim().toLowerCase();
    const usn = normalizeUsn((req.body && req.body.usn) || "");

    if (!email || !usn || email.length > 254 || !email.includes("@")) {
        return res.status(400).json({ success: false, message: "Email and USN are required." });
    }

    // 1) Rate limit FIRST, for every email, so a 429 never reveals eligibility.
    const slot = await otpGuard.reserveSend(email);
    if (!slot.ok) {
        await padTo(startedAt, getStartMinMs());
        return res.status(429).json({
            success: false,
            message: slot.reason === "locked" ? otpGuard.LOCK_MESSAGE : otpGuard.RATE_MESSAGE,
        });
    }

    // 2) Is this student eligible? (roster match, no account yet, not claimed by a real user)
    const [roster, existingUser] = await Promise.all([
        CollegeStudent.findOne({ email, usn, active: true }).lean(),
        User.findOne({ $or: [{ email }, { usn }] }).select("_id").lean(),
    ]);
    let eligible = !!roster && !existingUser;
    if (eligible && roster.claimedBy && (await User.exists({ _id: roster.claimedBy }))) {
        eligible = false;
    }

    // 3) Eligible: store the hashed code and send it. Everyone gets the same response.
    if (eligible) {
        const code = String(crypto.randomInt(100000, 1000000));
        await OneTimeCode.deleteMany({ email, purpose: "register" });
        await OneTimeCode.create({
            purpose: "register",
            email,
            codeHash: sha256(code),
            meta: { usn },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });
        const sent = sendCodeEmail({ email, name: roster.name, code });
        // On long-running servers do not wait. On serverless hosts set REGISTER_AWAIT_EMAIL=true.
        if (process.env.REGISTER_AWAIT_EMAIL === "true") await sent;
    }

    await padTo(startedAt, getStartMinMs());
    return res.status(200).json({ success: true, message: GENERIC_START_SUCCESS });
});

// @route  POST /api/auth/student/register/verify
const studentRegisterVerify = asyncHandler(async (req, res) => {
    const body = req.body || {};
    const email = String(body.email || "").trim().toLowerCase();
    const usn = normalizeUsn(body.usn || "");
    const code = String(body.code || "").trim();
    const { name, dob, password } = body;

    if (!email || !usn || !/^\d{6}$/.test(code)) {
        return res.status(400).json({ success: false, message: "Email, USN and the 6-digit code are required." });
    }

    // 1) Locked? Same answer for every email.
    if (await otpGuard.isLocked(email)) {
        return res.status(429).json({ success: false, message: otpGuard.LOCK_MESSAGE });
    }

    // 2) Check the code BEFORE saying anything about the roster or existing accounts.
    const otc = await OneTimeCode.findOne({
        email,
        purpose: "register",
        usedAt: null,
        expiresAt: { $gt: new Date() },
    });
    const codeOk =
        !!otc &&
        otc.attempts < otc.maxAttempts &&
        !!otc.meta &&
        otc.meta.usn === usn &&
        safeEqualHex(otc.codeHash, sha256(code));

    if (!codeOk) {
        // Counts for ANY email (even one with no code), so locking cannot reveal eligibility.
        await otpGuard.recordFailedCode(email);
        if (otc) {
            await OneTimeCode.updateOne(
                { _id: otc._id, attempts: { $lt: otc.maxAttempts } },
                { $inc: { attempts: 1 } }
            );
        }
        return res.status(400).json({ success: false, message: VERIFY_FAIL_MESSAGE });
    }

    // 3) The code is valid, so the caller owns the inbox. Specific messages are fine from here.
    const roster = await CollegeStudent.findOne({ email, usn, active: true });
    if (!roster) {
        return res.status(400).json({ success: false, message: "College record not found for this email and USN." });
    }

    // 4) Typos here do NOT burn the code and do NOT count as failed attempts.
    const submittedName = sanitizeDisplayName(name);
    if (!submittedName || !compareNames(submittedName, roster.name)) {
        return res.status(400).json({ success: false, message: "Submitted name does not match college records." });
    }
    const submittedDob = dob ? normalizeDob(dob) : "";
    if (roster.dob && (!submittedDob || !compareDobs(roster.dob, submittedDob))) {
        return res.status(400).json({ success: false, message: "Submitted date of birth does not match college records." });
    }
    if (typeof password !== "string" || password.length < 8 || password.length > 72) {
        return res.status(400).json({ success: false, message: "Password must be between 8 and 72 characters." });
    }

    // 5) Atomic claim (shared with the Google path).
    const claim = await claimRosterRow(roster._id);
    if (!claim.ok) {
        const message =
            claim.reason === "registered"
                ? "This student record is already registered. Please sign in."
                : claim.reason === "in_progress"
                ? "Registration is already in progress for this record. Please try again in 2 minutes."
                : "This college record is unavailable. Please contact your college administrator.";
        return res.status(409).json({ success: false, message });
    }

    // 6) Create the account. If that fails, give the claim back.
    let newUser;
    try {
        newUser = await User.create({
            _id: claim.userId,
            name: roster.name,
            email,
            usn,
            dob: roster.dob || submittedDob,
            password, // hashed by the User pre-save hook
            role: "student",
            registrationCompleted: false,
            onboardingStep: "quiz",
            tokenVersion: 0,
            accountStatus: "active",
            branch: roster.branch || "",
            college: roster.college || "",
            semester: roster.semester || "",
            mobile: roster.mobile || "",
        });
    } catch (err) {
        await releaseRosterClaim(roster._id, claim.userId);
        if (err && err.code === 11000) {
            return res.status(409).json({ success: false, message: "An account already exists for this email or USN. Please sign in." });
        }
        throw err;
    }

    // 7) Burn the code only now that the account exists.
    await OneTimeCode.updateOne({ _id: otc._id, usedAt: null }, { $set: { usedAt: new Date() } });
    await otpGuard.clearFailedAttempts(email);

    return res.status(201).json({
        success: true,
        message: "Identity verified. Please complete your reading profile.",
        data: { token: generateOnboardingToken(newUser) },
    });
});

module.exports = { studentRegisterStart, studentRegisterVerify };
