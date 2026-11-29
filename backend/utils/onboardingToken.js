const jwt = require("jsonwebtoken");

/**
 * Short-lived, purpose-scoped Google onboarding tokens.
 *
 * When a student's Google account is verified AND found in college records but
 * they have no BookNexus profile yet, we do not create a user document and we
 * do not issue a login token. Instead we issue a Google onboarding token that:
 *
 *   - carries the Google-verified email, subject id, and name (never a client value),
 *   - is marked `purpose: "google_onboarding"` so it cannot be used as a login token
 *     or confused with user-bound `purpose: "onboarding"` tokens,
 *   - expires in 30 minutes.
 *
 * Registration endpoints take the email from this token, never from the body.
 */

const GOOGLE_ONBOARDING_PURPOSE = "google_onboarding";
const ONBOARDING_TTL = "30m";

function signGoogleOnboardingToken({ email, googleId, name }) {
    if (!email) throw new Error("Cannot issue an onboarding token without a verified email");
    return jwt.sign(
        {
            purpose: GOOGLE_ONBOARDING_PURPOSE,
            email: String(email).trim().toLowerCase(),
            googleId: googleId || null,
            name: name || "",
        },
        process.env.JWT_SECRET,
        { expiresIn: ONBOARDING_TTL }
    );
}

/**
 * Verify a Google onboarding token. Throws when the signature is bad, the token has
 * expired, or the token is any other kind of token (e.g. a normal login JWT or user onboarding token).
 */
function verifyGoogleOnboardingToken(token) {
    if (!token) throw new Error("Google onboarding token is required");
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded || decoded.purpose !== GOOGLE_ONBOARDING_PURPOSE) {
        throw new Error("This token is not a valid Google registration token");
    }
    if (!decoded.email) {
        throw new Error("Registration token does not carry a verified email");
    }
    return {
        email: String(decoded.email).trim().toLowerCase(),
        googleId: decoded.googleId || null,
        name: decoded.name || "",
    };
}

/** Pull a bearer token out of the Authorization header. */
function bearerToken(req) {
    const header = req.headers && req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) return null;
    const value = header.slice(7).trim();
    return value || null;
}

module.exports = {
    GOOGLE_ONBOARDING_PURPOSE,
    ONBOARDING_PURPOSE: GOOGLE_ONBOARDING_PURPOSE,
    signGoogleOnboardingToken,
    signOnboardingToken: signGoogleOnboardingToken,
    verifyGoogleOnboardingToken,
    verifyOnboardingToken: verifyGoogleOnboardingToken,
    bearerToken,
};
