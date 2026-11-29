const asyncHandler = require("express-async-handler");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const User = require("../models/user");
const OneTimeCode = require("../models/OneTimeCode");
const { sha256 } = require("../utils/secure");
const otpGuard = require("../services/otpGuard");

const START_MIN_MS = Number(process.env.REGISTER_START_MIN_MS || 1500);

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

function safeEqualHex(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const ba = Buffer.from(a, "hex");
    const bb = Buffer.from(b, "hex");
    return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function sendResetCodeEmail({ email, name, code }) {
    return (async () => {
        try {
            const { sendRawEmail } = require("../services/emailService");
            const result = await sendRawEmail({
                to: email,
                subject: "Your BookNexus Password Reset Code",
                html: `<p>Hello ${name || "Student"},</p><p>Your password reset code is <strong>${code}</strong>. It expires in 10 minutes.</p><p>If you did not request a password reset, you can safely ignore this email.</p>`,
            });
            if (result && (result.success === false || result.ok === false)) {
                throw new Error(result.error || result.message || "Email dispatch failed");
            }
        } catch (err) {
            console.warn("[PasswordReset] Email delivery failed:", err.message);
            await otpGuard.releaseSend(email, "reset").catch(() => {});
        }
    })();
}

// 4.1 POST /api/auth/student/forgot-password { email }
const studentForgotPassword = asyncHandler(async (req, res) => {
    const startedAt = Date.now();
    const email = String((req.body && req.body.email) || "").trim().toLowerCase();

    if (!email || !email.includes("@")) {
        await padTo(startedAt, START_MIN_MS);
        return res.status(200).json({
            success: true,
            message: "If an active student account exists for this email, a verification code has been sent.",
        });
    }

    // Reserve a send for EVERY email before any lookup
    const slot = await otpGuard.reserveSend(email, "reset");
    if (!slot.ok) {
        await padTo(startedAt, START_MIN_MS);
        return res.status(429).json({
            success: false,
            message: slot.reason === "locked" ? otpGuard.LOCK_MESSAGE : otpGuard.RATE_MESSAGE,
        });
    }

    // Query active student only
    const user = await User.findOne({ email, role: "student", accountStatus: "active" })
        .select("_id name email")
        .lean();

    if (user) {
        const code = String(crypto.randomInt(100000, 1000000));
        await OneTimeCode.deleteMany({ email, purpose: "reset" });
        await OneTimeCode.create({
            purpose: "reset",
            email,
            codeHash: sha256(code),
            meta: { kind: "forgot", userId: user._id },
            attempts: 0,
            maxAttempts: 5,
            expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });

        const sent = sendResetCodeEmail({ email, name: user.name, code });
        if (process.env.REGISTER_AWAIT_EMAIL === "true") await sent;
    }

    await padTo(startedAt, START_MIN_MS);
    return res.status(200).json({
        success: true,
        message: "If an active student account exists for this email, a verification code has been sent.",
    });
});

// 4.2 POST /api/auth/student/reset-password { email, code, password }
const studentResetPassword = asyncHandler(async (req, res) => {
    const body = req.body || {};
    const email = String(body.email || "").trim().toLowerCase();
    const code = String(body.code || "").trim();
    const password = String(body.password || "");

    if (!email || !/^\d{6}$/.test(code)) {
        return res.status(400).json({
            success: false,
            message: "Email and a valid 6-digit verification code are required.",
        });
    }

    // Check if locked
    if (await otpGuard.isLocked(email, "reset")) {
        return res.status(429).json({
            success: false,
            message: otpGuard.LOCK_MESSAGE,
        });
    }

    // Look up active unused code
    const otc = await OneTimeCode.findOne({
        email,
        purpose: "reset",
        usedAt: null,
        expiresAt: { $gt: new Date() },
    });

    const codeOk =
        !!otc &&
        otc.attempts < otc.maxAttempts &&
        otc.meta &&
        otc.meta.kind === "forgot" &&
        safeEqualHex(otc.codeHash, sha256(code));

    if (!codeOk) {
        await otpGuard.recordFailedCode(email, "reset");
        if (otc) {
            await OneTimeCode.updateOne(
                { _id: otc._id, attempts: { $lt: otc.maxAttempts } },
                { $inc: { attempts: 1 } }
            );
        }
        return res.status(400).json({
            success: false,
            message: "Invalid or expired verification code.",
        });
    }

    // Password validation (8 to 72 characters)
    if (password.length < 8 || password.length > 72) {
        return res.status(400).json({
            success: false,
            message: "Password must be between 8 and 72 characters.",
        });
    }

    // Check student user & ensure new password differs from current
    const user = await User.findOne({ email, role: "student" }).select("+password");
    if (!user) {
        return res.status(400).json({
            success: false,
            message: "Invalid or expired verification code.",
        });
    }

    if (user.password) {
        const isSame = await bcrypt.compare(password, user.password);
        if (isSame) {
            return res.status(400).json({
                success: false,
                message: "New password cannot be the same as your current password.",
            });
        }
    }

    // Atomic code consumption
    const consumed = await OneTimeCode.findOneAndUpdate(
        { _id: otc._id, usedAt: null, expiresAt: { $gt: new Date() } },
        { $set: { usedAt: new Date() } },
        { new: true }
    );
    if (!consumed) {
        return res.status(400).json({
            success: false,
            message: "Invalid or expired verification code.",
        });
    }

    // Atomic password update + tokenVersion increment
    const salt = await bcrypt.genSalt(10);
    const newHash = await bcrypt.hash(password, salt);
    await User.findByIdAndUpdate(
        user._id,
        {
            $set: { password: newHash, passwordChangedAt: new Date() },
            $inc: { tokenVersion: 1 },
        },
        { new: true }
    );

    // Clear failed attempts upon successful reset
    await otpGuard.clearFailedAttempts(email, "reset");

    return res.status(200).json({
        success: true,
        message: "Password reset successfully. Please sign in with your new password.",
    });
});

// 4.3 POST /api/auth/set-password { token, password }
const setPassword = asyncHandler(async (req, res) => {
    const token = String((req.body && req.body.token) || "").trim();
    const password = String((req.body && req.body.password) || "");

    if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
        return res.status(400).json({
            success: false,
            message: "Invalid or expired password setup link.",
        });
    }

    if (password.length < 8 || password.length > 72) {
        return res.status(400).json({
            success: false,
            message: "Password must be between 8 and 72 characters.",
        });
    }

    const tokenHash = sha256(token);
    const otc = await OneTimeCode.findOne({
        purpose: "reset",
        codeHash: tokenHash,
        usedAt: null,
        expiresAt: { $gt: new Date() },
    });

    if (!otc || !otc.meta || otc.meta.kind !== "setup" || !otc.meta.userId) {
        return res.status(400).json({
            success: false,
            message: "Invalid or expired password setup link.",
        });
    }

    const user = await User.findById(otc.meta.userId).select("+password +role");
    if (!user || user.role === "admin") {
        return res.status(400).json({
            success: false,
            message: "Invalid or expired password setup link.",
        });
    }

    if (user.password) {
        const isSame = await bcrypt.compare(password, user.password);
        if (isSame) {
            return res.status(400).json({
                success: false,
                message: "New password cannot be the same as your current password.",
            });
        }
    }

    // Atomic consumption
    const consumed = await OneTimeCode.findOneAndUpdate(
        { _id: otc._id, usedAt: null, expiresAt: { $gt: new Date() } },
        { $set: { usedAt: new Date() } },
        { new: true }
    );
    if (!consumed) {
        return res.status(400).json({
            success: false,
            message: "Invalid or expired password setup link.",
        });
    }

    const salt = await bcrypt.genSalt(10);
    const newHash = await bcrypt.hash(password, salt);
    await User.findByIdAndUpdate(
        user._id,
        {
            $set: { password: newHash, passwordChangedAt: new Date() },
            $inc: { tokenVersion: 1 },
        },
        { new: true }
    );

    return res.status(200).json({
        success: true,
        message: "Password set successfully. Please sign in.",
    });
});

module.exports = {
    studentForgotPassword,
    studentResetPassword,
    setPassword,
};
