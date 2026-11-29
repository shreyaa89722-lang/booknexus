const OtpRateLimit = require("../models/OtpRateLimit");
const OneTimeCode = require("../models/OneTimeCode");

const DEFAULT_PURPOSE = "register";
const HOUR_MS = 60 * 60 * 1000;
const COOLDOWN_MS = 60 * 1000;
const MAX_SENDS = 5;
const MAX_FAILED = 5;

const LOCK_MESSAGE =
    "Too many incorrect codes. Registration is locked for this email for 1 hour. " +
    "Please contact your college administrator to unlock it.";
const RATE_MESSAGE =
    "Too many verification requests for this email. Please wait and try again later.";

async function dropExpired(email, purpose = DEFAULT_PURPOSE) {
    // The TTL monitor can lag by about a minute; do not let stale windows count.
    await OtpRateLimit.deleteOne({ email, purpose, expiresAt: { $lte: new Date() } });
}

/**
 * Reserve one OTP send for this email (max 5 per hour, 60-second cooldown).
 * ONE conditional findOneAndUpdate; the unique index on (email, purpose)
 * turns a failed condition into E11000, which we report as limited/locked.
 * Call this for EVERY email before looking at the roster, so the answer
 * never depends on whether the student is eligible.
 */
async function reserveSend(email, purpose = DEFAULT_PURPOSE) {
    const now = new Date();
    await dropExpired(email, purpose);
    try {
        const doc = await OtpRateLimit.findOneAndUpdate(
            {
                email,
                purpose,
                isLocked: { $ne: true },
                sendCount: { $lt: MAX_SENDS },
                $or: [{ lastSentAt: null }, { lastSentAt: { $lte: new Date(now.getTime() - COOLDOWN_MS) } }],
            },
            {
                $inc: { sendCount: 1 },
                $set: { lastSentAt: now },
                $setOnInsert: {
                    failedAttempts: 0,
                    isLocked: false,
                    expiresAt: new Date(now.getTime() + HOUR_MS), // fixed 1-hour window
                },
            },
            { upsert: true, new: true }
        );
        return { ok: true, doc };
    } catch (err) {
        if (err && err.code === 11000) {
            const existing = await OtpRateLimit.findOne({ email, purpose }).lean();
            return { ok: false, reason: existing && existing.isLocked ? "locked" : "limited" };
        }
        throw err;
    }
}

/** Give back a send that never reached the student's inbox. */
async function releaseSend(email, purpose = DEFAULT_PURPOSE) {
    await OtpRateLimit.updateOne(
        { email, purpose, sendCount: { $gt: 0 } },
        { $inc: { sendCount: -1 } }
    );
}

async function isLocked(email, purpose = DEFAULT_PURPOSE) {
    const doc = await OtpRateLimit.findOne({
        email,
        purpose,
        isLocked: true,
        expiresAt: { $gt: new Date() },
    }).select("_id").lean();
    return !!doc;
}

/**
 * Count one wrong code for this email. Works for ANY email (even one that was
 * never sent a code), so locking behaves the same for eligible and ineligible
 * addresses. Locks for one hour from the moment of locking.
 */
async function recordFailedCode(email, purpose = DEFAULT_PURPOSE) {
    await dropExpired(email, purpose);
    const now = new Date();
    const run = () =>
        OtpRateLimit.findOneAndUpdate(
            { email, purpose },
            {
                $inc: { failedAttempts: 1 },
                $setOnInsert: {
                    sendCount: 0,
                    lastSentAt: null,
                    isLocked: false,
                    expiresAt: new Date(now.getTime() + HOUR_MS),
                },
            },
            { upsert: true, new: true }
        );
    let doc;
    try {
        doc = await run();
    } catch (err) {
        if (err && err.code === 11000) doc = await run(); // two upserts raced; the doc exists now
        else throw err;
    }
    if (doc.failedAttempts >= MAX_FAILED && !doc.isLocked) {
        await OtpRateLimit.updateOne(
            { _id: doc._id },
            { $set: { isLocked: true, expiresAt: new Date(Date.now() + HOUR_MS) } }
        );
    }
    return doc;
}

async function clearFailedAttempts(email, purpose = DEFAULT_PURPOSE) {
    await OtpRateLimit.updateOne({ email, purpose }, { $set: { failedAttempts: 0 } });
}

/** Admin unlock: forgets all send counts, failures and pending codes for this email and purpose. */
async function clearRegistrationLock(email, purpose = DEFAULT_PURPOSE) {
    await OtpRateLimit.deleteMany({ email, purpose });
    await OneTimeCode.deleteMany({ email, purpose });
}

module.exports = {
    reserveSend,
    releaseSend,
    isLocked,
    recordFailedCode,
    clearFailedAttempts,
    clearRegistrationLock,
    LOCK_MESSAGE,
    RATE_MESSAGE,
    MAX_SENDS,
    MAX_FAILED,
    COOLDOWN_MS,
    HOUR_MS,
};
