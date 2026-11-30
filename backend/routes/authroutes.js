const express = require("express");
const {
    checkEmail,
    registerUser,
    registerStep1,
    registerStep2,
    getOnboardingStatus,
    loginUser,
    studentLogin,
    librarianLogin,
    adminLogin,
    verifyRoleEligibility,
    roleLogin,
    getMe,
    updatePreferences,
    getEmailPreferences,
    updateEmailPreferences,
    logoutUser,
    forgotPasswordRequestOtp,
    forgotPasswordVerifyOtp,
    forgotPasswordReset,
} = require("../controllers/authController");
const {
    studentRegisterStart,
    studentRegisterVerify,
} = require("../controllers/studentRegistrationController");
const {
    studentForgotPassword,
    studentResetPassword,
    setPassword,
} = require("../controllers/passwordResetController");
const rateLimit = require("express-rate-limit");
const {
    googleLogin,
    confirmGoogleNumber,
    getGoogleConfig,
    getGoogleChallengeInfo,
    verifyGoogleChallenge,
    pollGoogleChallenge,
} = require("../controllers/googleAuthController");
const {
    verifyStudentIdentity,
    completeStudentOnboarding,
} = require("../controllers/onboardingController");
const { protect, protectOnboarding, protectGoogleOnboarding } = require("../middleware/authMiddleware");
const { validate, registerRules, loginRules } = require("../middleware/validators");

const router = express.Router();

// --- Rate Limiting: Dual-key (IP and route:email, 15 minute window, max 10 attempts) ---
const loginIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    validate: false,
    message: { success: false, message: "Too many login attempts from this IP. Please try again after 15 minutes." },
});

const loginAccountLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => {
        const raw = req.body && (req.body.email || req.body.identifier || req.body.usn);
        const account = raw ? String(raw).toLowerCase().trim() : "anonymous";
        const route = (req.baseUrl || "") + (req.path || "");
        return `${route}:${account}`;
    },
    validate: false,
    message: { success: false, message: "Too many login attempts for this account. Please try again after 15 minutes." },
});

// --- Role-specific authentication routes ---
router.post("/student/login", loginIpLimiter, loginAccountLimiter, studentLogin);
router.post("/librarian/login", loginIpLimiter, loginAccountLimiter, librarianLogin);
router.post("/admin/login", loginIpLimiter, loginAccountLimiter, adminLogin);

// --- Legacy role-login: returns HTTP 410 Gone ---
router.post("/role-login", roleLogin);

// --- Legacy login: restricted strictly to students ---
router.post("/login", loginIpLimiter, loginAccountLimiter, loginRules, validate, loginUser);

// --- Student authentication: Google number matching gated on approved college roster ---
const googleIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "test" ? 1000 : 10,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    message: { success: false, message: "Too many Google sign-in attempts from this IP. Please try again after 15 minutes." },
});

const confirmChallengeLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "test" ? 1000 : 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
        const id = (req.body && req.body.challengeId) || req.ip || "anon";
        return `challenge:${id}`;
    },
    validate: false,
    message: { success: false, message: "Too many confirmation attempts for this challenge." },
});

router.get("/google/config", getGoogleConfig);
router.post("/student/google", googleIpLimiter, googleLogin);
router.post("/student/google/confirm-number", googleIpLimiter, confirmChallengeLimiter, confirmGoogleNumber);

// Legacy Google endpoint (returns 410 Gone; forces frontend to use student/google with number matching)
router.post("/google", (req, res) => res.status(410).json({
    success: false,
    message: "Endpoint retired. Google sign-in is handled via /api/auth/student/google with number matching.",
}));

// Retired Google flow endpoints (410 Gone)
router.get("/google/challenge-info", getGoogleChallengeInfo);
router.post("/google/verify-challenge", verifyGoogleChallenge);
router.get("/google/poll-status", pollGoogleChallenge);

// Onboarding endpoints
router.post("/onboarding/verify-identity", protectGoogleOnboarding, verifyStudentIdentity);
router.post("/complete-onboarding", protectGoogleOnboarding, completeStudentOnboarding);
router.get("/onboarding/status", protectOnboarding, getOnboardingStatus);

// Check email rate limiter (20 requests per 15 min per IP)
const checkEmailIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    message: { success: false, message: "Too many email verification requests from this IP. Please try again after 15 minutes." },
});

const registerStartLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "test" ? 1000 : 10,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    message: { success: false, message: "Too many registration attempts from this IP. Please try again after 15 minutes." },
});

const verifyIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    validate: false,
    message: { success: false, message: "Too many verification attempts from this IP. Please try again after 15 minutes." },
});

const verifyAccountLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => {
        const raw = req.body && (req.body.email || req.body.identifier || req.body.usn);
        const account = raw ? String(raw).toLowerCase().trim() : "anonymous";
        const route = (req.baseUrl || "") + (req.path || "");
        return `${route}:${account}`;
    },
    validate: false,
    message: { success: false, message: "Too many verification attempts for this account. Please try again after 15 minutes." },
});

// Role eligibility & email checking (GET /check-email removed to prevent query-string email leaks)
router.post("/student/check-email", checkEmailIpLimiter, checkEmail);
router.post("/check-email", checkEmailIpLimiter, checkEmail);
router.post("/verify-role-eligibility", verifyRoleEligibility);

// --- Student registration endpoints ---
router.post("/student/register/start", registerStartLimiter, studentRegisterStart);
router.post("/student/register/verify", verifyIpLimiter, verifyAccountLimiter, studentRegisterVerify);
router.post("/register-step2", protectOnboarding, registerStep2);

// --- Retired registration endpoints (403 Forbidden) ---
router.post("/register-step1", registerStep1);
router.post("/register", registerUser);

// --- Stage 4: Password Reset endpoints ---
const resetIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "test" ? 1000 : 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    validate: false,
    message: { success: false, message: "Too many password reset requests from this IP. Please try again after 15 minutes." },
});

const resetAccountLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "test" ? 1000 : 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => {
        const raw = req.body && req.body.email;
        const account = raw ? String(raw).toLowerCase().trim() : "anonymous";
        const route = (req.baseUrl || "") + (req.path || "");
        return `${route}:${account}`;
    },
    validate: false,
    message: { success: false, message: "Too many reset attempts for this account. Please try again after 15 minutes." },
});

router.post("/student/forgot-password", resetIpLimiter, studentForgotPassword);
router.post("/student/reset-password", resetIpLimiter, resetAccountLimiter, studentResetPassword);
router.post("/set-password", resetIpLimiter, setPassword);

// --- Retired forgot-password endpoints (410 Gone) ---
router.post("/forgot-password/request-otp", forgotPasswordRequestOtp);
router.post("/forgot-password/verify-otp", forgotPasswordVerifyOtp);
router.post("/forgot-password/reset-password", forgotPasswordReset);
router.post("/forgot-password", forgotPasswordRequestOtp);
router.post("/reset-password", forgotPasswordReset);

router.post("/logout", protect, logoutUser);
router.get("/me", protect, getMe);
router.put("/preferences", protect, updatePreferences);
router.get("/email-preferences", protect, getEmailPreferences);
router.put("/email-preferences", protect, updateEmailPreferences);

module.exports = router;
