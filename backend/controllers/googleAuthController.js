const asyncHandler = require("express-async-handler");
const crypto = require("crypto");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { OAuth2Client } = require("google-auth-library");
const User = require("../models/user");
const CollegeStudent = require("../models/collegeStudent");
const GoogleChallenge = require("../models/googleChallenge");
const generateToken = require("../utils/generateToken");
const { signGoogleOnboardingToken } = require("../utils/onboardingToken");
const { sha256 } = require("../utils/secure");

const configuredClientId = process.env.GOOGLE_CLIENT_ID;
const isValidClientId =
    configuredClientId &&
    !configuredClientId.includes("your_client_id_here") &&
    !configuredClientId.includes("YOUR_CLIENT_ID");
const client = isValidClientId ? new OAuth2Client(configuredClientId) : new OAuth2Client();

const VALID_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];

const UNREGISTERED_GOOGLE_MESSAGE =
    "This Gmail account is not registered with your college. Please contact your college administrator.";

function normalizeEmail(email) {
    if (!email) return "";
    return String(email).trim().toLowerCase();
}

function safeEqualHex(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const ba = Buffer.from(a, "hex");
    const bb = Buffer.from(b, "hex");
    return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Cryptographically verify Google ID token.
 */
async function verifyGoogleIdToken(credential) {
    // In test environment, allow mock tokens for unit testing
    if (process.env.NODE_ENV === "test" && credential && credential.startsWith("mock-google-token:")) {
        const parts = credential.split(":");
        return {
            email: normalizeEmail(parts[1]),
            googleId: parts[2] || "google-id-" + parts[1],
            name: parts[3] || parts[1].split("@")[0],
        };
    }

    if (!isValidClientId) {
        const err = new Error("Google OAuth Client ID is not configured on the server");
        err.status = 500;
        throw err;
    }

    let payload;
    try {
        const ticket = await client.verifyIdToken({
            idToken: credential,
            audience: configuredClientId,
        });
        payload = ticket.getPayload();
    } catch (e) {
        console.warn("Google verifyIdToken failed:", e.message);
        const err = new Error("Google sign-in could not be verified. Please try again.");
        err.status = 401;
        throw err;
    }

    if (!payload) {
        const err = new Error("Google sign-in could not be verified. Please try again.");
        err.status = 401;
        throw err;
    }
    if (!VALID_ISSUERS.includes(payload.iss)) {
        const err = new Error("Google sign-in could not be verified (unexpected token issuer).");
        err.status = 401;
        throw err;
    }
    if (payload.aud !== configuredClientId) {
        const err = new Error("Google sign-in could not be verified (token audience mismatch).");
        err.status = 401;
        throw err;
    }
    if (!payload.email) {
        const err = new Error("Your Google account did not share an email address.");
        err.status = 400;
        throw err;
    }
    if (payload.email_verified !== true) {
        const err = new Error(
            "Your Google email address is not verified. Please verify it with Google and try again."
        );
        err.status = 401;
        throw err;
    }
    if (!payload.sub) {
        const err = new Error("Google sign-in could not be verified (missing subject).");
        err.status = 401;
        throw err;
    }

    return {
        email: normalizeEmail(payload.email),
        googleId: String(payload.sub),
        name: payload.name || normalizeEmail(payload.email).split("@")[0],
    };
}

function studentPayload(user, token) {
    return {
        _id: user._id,
        name: user.name,
        email: user.email,
        usn: user.usn || "",
        dob: user.dob || "",
        role: user.role || "student",
        branch: user.branch || "",
        college: user.college || "",
        semester: user.semester || "",
        mobile: user.mobile || "",
        preferredName: user.preferredName || (user.name ? user.name.split(" ")[0] : ""),
        bio: user.bio || "",
        preferences: user.preferences || { genres: [], authors: [], subjects: [] },
        emailPreferences: user.emailPreferences,
        registrationCompleted: user.registrationCompleted !== false,
        quizCompleted: user.quizCompleted !== false,
        onboardingStep: user.onboardingStep || "completed",
        token,
    };
}

// 6.1 POST /api/auth/student/google & POST /api/auth/google
const googleLogin = asyncHandler(async (req, res) => {
    const { credential, accessToken } = req.body || {};

    if (!credential && !accessToken) {
        return res.status(400).json({
            success: false,
            message: "A Google ID token is required. Please sign in through the Google account chooser.",
        });
    }

    let verified;
    try {
        if (credential) {
            verified = await verifyGoogleIdToken(credential);
        } else {
            const gRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (!gRes.ok) {
                return res.status(401).json({
                    success: false,
                    message: "Failed to verify Google access token with Google API",
                });
            }
            const info = await gRes.json();
            if (!info || !info.email) {
                return res.status(400).json({
                    success: false,
                    message: "Google userinfo did not contain an email address",
                });
            }
            if (info.email_verified === false) {
                return res.status(401).json({
                    success: false,
                    message: "Your Google email is not verified. Please verify your Google account before signing in.",
                });
            }
            verified = {
                email: normalizeEmail(info.email),
                googleId: String(info.sub),
                name: info.name || normalizeEmail(info.email).split("@")[0],
            };
        }
    } catch (err) {
        return res.status(err.status || 401).json({
            success: false,
            message: err.message || "Google authentication failed",
        });
    }

    const { email, googleId, name } = verified;
    const cleanEmail = normalizeEmail(email);

    // Gate on approved college roster
    const rosterStudent = await CollegeStudent.findOne({ email: cleanEmail, active: true }).lean();
    if (!rosterStudent) {
        return res.status(403).json({
            success: false,
            message: UNREGISTERED_GOOGLE_MESSAGE,
        });
    }

    // Lookup existing user if already registered
    const existingUser = await User.findOne({
        $or: [{ email: cleanEmail }, ...(googleId ? [{ googleId }] : [])],
    });

    // Generate 2-digit challenge number (10 - 99)
    const displayedNumber = crypto.randomInt(10, 100);

    // Generate 2 distinct distractors (10 - 99)
    const distractors = [];
    while (distractors.length < 2) {
        const d = crypto.randomInt(10, 100);
        if (d !== displayedNumber && !distractors.includes(d)) {
            distractors.push(d);
        }
    }

    // Shuffle 3 options
    const options = [displayedNumber, ...distractors];
    for (let i = options.length - 1; i > 0; i--) {
        const j = crypto.randomInt(0, i + 1);
        [options[i], options[j]] = [options[j], options[i]];
    }

    // Generate random secret and answer hash
    const secret = crypto.randomBytes(32).toString("hex");
    const answerHash = sha256(secret + String(displayedNumber));

    // Clear previous pending challenges for this email
    await GoogleChallenge.deleteMany({ email: cleanEmail });

    const challenge = await GoogleChallenge.create({
        email: cleanEmail,
        googleId,
        userId: existingUser ? existingUser._id : null,
        name,
        answerHash,
        attempts: 0,
        maxAttempts: 3,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000), // 5 minutes TTL
    });

    return res.status(200).json({
        success: true,
        challengeId: challenge._id,
        secret,
        displayedNumber,
        options,
        message: "Please select the matching number on your screen to complete sign-in.",
    });
});

// 6.2 POST /api/auth/student/google/confirm-number
const confirmGoogleNumber = asyncHandler(async (req, res) => {
    const { challengeId, secret, selectedNumber } = req.body || {};

    if (!challengeId || !mongoose.Types.ObjectId.isValid(challengeId) || !secret || selectedNumber === undefined) {
        return res.status(400).json({
            success: false,
            message: "Challenge ID, secret, and selected number are required.",
        });
    }

    const challenge = await GoogleChallenge.findById(challengeId);
    if (!challenge || challenge.usedAt !== null || challenge.expiresAt <= new Date()) {
        return res.status(400).json({
            success: false,
            message: "Challenge expired or invalid. Please sign in again.",
        });
    }

    if (challenge.attempts >= challenge.maxAttempts) {
        return res.status(429).json({
            success: false,
            message: "Too many failed attempts. Please sign in again.",
        });
    }

    const candidateHash = sha256(secret + String(selectedNumber));
    const isMatch = safeEqualHex(challenge.answerHash, candidateHash);

    if (!isMatch) {
        const updated = await GoogleChallenge.findByIdAndUpdate(
            challenge._id,
            { $inc: { attempts: 1 } },
            { new: true }
        );
        const remaining = Math.max(0, updated.maxAttempts - updated.attempts);
        if (remaining === 0) {
            return res.status(429).json({
                success: false,
                message: "Too many failed attempts. Please sign in again.",
            });
        }
        return res.status(400).json({
            success: false,
            message: `Incorrect number selected. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`,
        });
    }

    // Atomic consumption
    const consumed = await GoogleChallenge.findOneAndUpdate(
        { _id: challenge._id, usedAt: null, expiresAt: { $gt: new Date() } },
        { $set: { usedAt: new Date() } },
        { new: true }
    );
    if (!consumed) {
        return res.status(400).json({
            success: false,
            message: "Challenge already used or expired.",
        });
    }

    // Resolve user state
    const cleanEmail = normalizeEmail(challenge.email);
    const existingUser = await User.findOne({
        $or: [{ email: cleanEmail }, ...(challenge.googleId ? [{ googleId: challenge.googleId }] : [])],
    });

    if (existingUser) {
        // Link googleId if missing
        if (!existingUser.googleId && challenge.googleId) {
            existingUser.googleId = challenge.googleId;
            await existingUser.save();
        }

        // Account suspended check
        if (existingUser.accountStatus === "suspended") {
            return res.status(403).json({
                success: false,
                message: "This account has been suspended. Please contact your college administrator.",
            });
        }

        // Incomplete profile check
        if (existingUser.registrationCompleted === false) {
            const token = jwt.sign(
                { id: existingUser._id, role: existingUser.role, purpose: "onboarding", tokenVersion: existingUser.tokenVersion || 0 },
                process.env.JWT_SECRET,
                { expiresIn: "30m" }
            );
            return res.status(200).json({
                success: true,
                needsOnboarding: true,
                token,
                user: {
                    _id: existingUser._id,
                    name: existingUser.name,
                    email: existingUser.email,
                    role: existingUser.role,
                    registrationCompleted: false,
                },
            });
        }

        // Fully completed student profile
        const sessionToken = generateToken(existingUser);
        notifySignIn(existingUser, req);

        return res.status(200).json({
            success: true,
            token: sessionToken,
            user: studentPayload(existingUser, sessionToken),
        });
    }

    // First-time roster student without a User profile yet
    const preAccountToken = signGoogleOnboardingToken({
        email: cleanEmail,
        googleId: challenge.googleId,
        name: challenge.name,
    });

    return res.status(200).json({
        success: true,
        needsOnboarding: true,
        token: preAccountToken,
        user: {
            email: cleanEmail,
            name: challenge.name,
            registrationCompleted: false,
        },
    });
});

// 6.3 Retired routes (410 Gone)
const getGoogleChallengeInfo = asyncHandler(async (req, res) => {
    return res.status(410).json({
        success: false,
        message: "Endpoint retired. Number matching challenge is handled via /api/auth/student/google.",
    });
});

const verifyGoogleChallenge = asyncHandler(async (req, res) => {
    return res.status(410).json({
        success: false,
        message: "Endpoint retired. Number matching challenge is confirmed via /api/auth/student/google/confirm-number.",
    });
});

const pollGoogleChallenge = asyncHandler(async (req, res) => {
    return res.status(410).json({
        success: false,
        message: "Endpoint retired. Polling has been replaced with direct number matching.",
    });
});

function notifySignIn(user, req) {
    try {
        const emailEventService = require("../services/emailEventService");
        emailEventService
            .onUserLogin(user, {
                time: new Date().toLocaleString("en-IN", {
                    timeZone: "Asia/Kolkata",
                    dateStyle: "full",
                    timeStyle: "medium",
                }),
                device: req.headers["user-agent"] || "Google Identity Services",
                ip: req.ip || "127.0.0.1",
            })
            .catch((e) => console.warn("Google sign-in event warning:", e.message));
    } catch (e) {
        /* notifications are best-effort */
    }
}

const getGoogleConfig = asyncHandler(async (req, res) => {
    res.json({
        success: true,
        clientId: process.env.GOOGLE_CLIENT_ID || "",
    });
});

module.exports = {
    googleLogin,
    confirmGoogleNumber,
    getGoogleConfig,
    verifyGoogleIdToken,
    normalizeEmail,
    UNREGISTERED_GOOGLE_MESSAGE,
    getGoogleChallengeInfo,
    verifyGoogleChallenge,
    pollGoogleChallenge,
};
