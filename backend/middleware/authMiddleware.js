const jwt = require("jsonwebtoken");
const asyncHandler = require("express-async-handler");
const User = require("../models/user");

if (!process.env.JWT_SECRET) {
    throw new Error("FATAL: JWT_SECRET environment variable is missing. Server refusing to start.");
}

// Protect routes - requires valid JWT authentication
const protect = asyncHandler(async (req, res, next) => {
    let token;

    if (
        req.headers.authorization &&
        req.headers.authorization.startsWith("Bearer")
    ) {
        token = req.headers.authorization.split(" ")[1];
    }

    if (!token) {
        res.status(401);
        throw new Error("Not authorized, no token provided");
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Purpose must be "session" (missing purpose accepted as session for backward compatibility)
        // Strictly reject any token whose purpose is not "session" (e.g. "onboarding", "reset")
        if (decoded.purpose && decoded.purpose !== "session") {
            res.status(401);
            throw new Error("Invalid session token. Onboarding tokens cannot access standard routes.");
        }

        if (!decoded || !decoded.id) {
            res.status(401);
            throw new Error("Not authorized, malformed token");
        }

        req.user = await User.findById(decoded.id).select("-password");
        if (!req.user) {
            res.status(401);
            throw new Error("User no longer exists");
        }

        // Account must be active
        if ((req.user.accountStatus ?? "active") !== "active") {
            res.status(401);
            throw new Error("This account is unavailable or suspended.");
        }

        // Token version must match database
        const tokenVersionInJwt = decoded.tokenVersion ?? 0;
        const userTokenVersion = req.user.tokenVersion ?? 0;
        if (tokenVersionInJwt !== userTokenVersion) {
            res.status(401);
            throw new Error("Session expired. Please sign in again.");
        }

        // Prevent incomplete student accounts from accessing protected features
        // Strict exact path comparison against an allowlist (cannot be bypassed by query string)
        const normalizedPath = (req.baseUrl || "") + (req.path || "");
        const INCOMPLETE_STUDENT_ALLOWED_PATHS = new Set([
            "/api/auth/me",
            "/api/auth/complete-onboarding",
            "/api/auth/logout",
        ]);

        if (
            req.user.role === "student" &&
            req.user.registrationCompleted === false &&
            !INCOMPLETE_STUDENT_ALLOWED_PATHS.has(normalizedPath)
        ) {
            res.status(403);
            throw new Error("Student onboarding incomplete. Please complete registration and quiz to access this feature.");
        }

        next();
    } catch (error) {
        if (res.statusCode !== 403) {
            res.status(401);
        }
        throw error;
    }
});

// Dedicated middleware for student onboarding routes
const protectOnboarding = asyncHandler(async (req, res, next) => {
    let token;

    if (
        req.headers.authorization &&
        req.headers.authorization.startsWith("Bearer")
    ) {
        token = req.headers.authorization.split(" ")[1];
    }

    if (!token) {
        res.status(401);
        throw new Error("Not authorized, onboarding token missing");
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Purpose MUST be "onboarding"
        if (decoded.purpose !== "onboarding") {
            res.status(401);
            throw new Error("Invalid token purpose. Onboarding token required.");
        }

        if (!decoded.id) {
            res.status(401);
            throw new Error("Not authorized, malformed token");
        }

        const user = await User.findById(decoded.id).select("-password");
        if (!user) {
            res.status(401);
            throw new Error("Student account not found");
        }

        // Account must be active
        if ((user.accountStatus ?? "active") !== "active") {
            res.status(401);
            throw new Error("This account is unavailable or suspended.");
        }

        // Token version must match
        const tokenVersionInJwt = decoded.tokenVersion ?? 0;
        const userTokenVersion = user.tokenVersion ?? 0;
        if (tokenVersionInJwt !== userTokenVersion) {
            res.status(401);
            throw new Error("Session expired. Please start registration again.");
        }

        // Registration must NOT be completed already (refuse already completed accounts)
        if (user.registrationCompleted === true) {
            res.status(403);
            throw new Error("Student onboarding has already been completed for this account.");
        }

        req.user = user;
        next();
    } catch (error) {
        if (res.statusCode !== 403) {
            res.status(401);
        }
        throw error;
    }
});

// Dedicated middleware for Google pre-account student onboarding routes
const protectGoogleOnboarding = asyncHandler(async (req, res, next) => {
    let token;

    if (
        req.headers.authorization &&
        req.headers.authorization.startsWith("Bearer")
    ) {
        token = req.headers.authorization.split(" ")[1];
    }

    if (!token) {
        res.status(401);
        throw new Error("Not authorized, Google onboarding token missing");
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Purpose MUST be "google_onboarding"
        if (decoded.purpose !== "google_onboarding") {
            res.status(401);
            throw new Error("Invalid token purpose. Google onboarding token required.");
        }

        if (!decoded.email) {
            res.status(401);
            throw new Error("Google onboarding token does not contain a verified email");
        }

        req.googleOnboarding = {
            email: String(decoded.email).trim().toLowerCase(),
            googleId: decoded.googleId || null,
            name: decoded.name || "",
        };

        next();
    } catch (error) {
        res.status(401);
        throw error;
    }
});

// Restricts a route to specific roles, e.g. authorize("admin")
const authorize = (...roles) => {
    return (req, res, next) => {
        if (!req.user || !roles.includes(req.user.role)) {
            res.status(403);
            throw new Error(`Role '${req.user?.role}' is not permitted to perform this action`);
        }
        next();
    };
};

module.exports = { protect, protectOnboarding, protectGoogleOnboarding, authorize };
