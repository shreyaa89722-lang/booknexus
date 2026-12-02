const asyncHandler = require("express-async-handler");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const User = require("../models/user");
const generateToken = require("../utils/generateToken");
const { generateOnboardingToken } = generateToken;
const { sendSignInNotification } = require("../services/emailService");
const { evaluateQuizSubmission } = require("../services/quizService");

// Constant-time protection: Generate dummy bcrypt hash at startup with cost 10
const DUMMY_BCRYPT_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);
const {
    normalizeNameForComparison,
    compareNames,
    sanitizeDisplayName,
    validateSafeProfileField,
    normalizeUsn,
    normalizeDob,
    compareDobs,
} = require("../utils/authIdentityUtils");

const { maskEmail, maskUsn } = require("../utils/secure");

// @desc   Legacy register (Retired)
// @route  POST /api/auth/register
const registerUser = asyncHandler(async (req, res) => {
    return res.status(403).json({
        success: false,
        message: "Endpoint retired. Please register via /api/auth/student/register/start.",
    });
});

// @desc   Student login
// @route  POST /api/auth/student/login
const studentLogin = asyncHandler(async (req, res) => {
    const rawIdentifier = (req.body.identifier || req.body.usn || req.body.email || "").trim();
    const { password } = req.body;

    if (!rawIdentifier || !password) {
        if (password) await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    const cleanIdentifier = rawIdentifier.toUpperCase();
    const lowerIdentifier = rawIdentifier.toLowerCase();

    // Query strictly for students
    const user = await User.findOne({
        role: "student",
        $or: [
            { email: lowerIdentifier },
            { usn: cleanIdentifier },
        ],
    }).select("+password");

    if (!user) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    const isPwMatch = await user.comparePassword(password);
    if (!isPwMatch) {
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    // Reveal suspended status only after valid password match
    if (user.accountStatus === "suspended") {
        return res.status(403).json({
            success: false,
            message: "Account is suspended. Please contact your college administrator."
        });
    }

    // Check incomplete onboarding status
    if (user.registrationCompleted === false) {
        return res.json({
            success: true,
            needsOnboarding: true,
            message: "Student registration is incomplete. Please complete your profile and quiz.",
            data: {
                _id: user._id,
                name: user.name,
                email: user.email,
                usn: user.usn,
                dob: user.dob || "",
                role: user.role,
                onboardingStep: user.onboardingStep || "details",
                token: generateOnboardingToken(user),
            },
        });
    }

    // Trigger sign-in alert email
    try {
        const emailEventService = require("../services/emailEventService");
        emailEventService.onUserLogin(user, {
            time: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "full", timeStyle: "medium" }),
            device: req.headers["user-agent"] || "Web Browser",
            ip: req.ip || "127.0.0.1",
        }).catch((e) => console.warn("Sign-in notification warning:", e.message));
    } catch (notifyErr) { }

    res.json({
        success: true,
        data: {
            _id: user._id,
            name: user.name,
            email: user.email,
            usn: user.usn,
            dob: user.dob || "",
            role: user.role,
            branch: user.branch,
            college: user.college,
            semester: user.semester,
            registrationCompleted: user.registrationCompleted,
            quizCompleted: user.quizCompleted,
            preferredName: user.preferredName,
            bio: user.bio,
            preferences: user.preferences,
            emailPreferences: user.emailPreferences,
            token: generateToken(user),
        },
    });
});

// @desc   Login a user (Legacy alias - restricted to students only)
// @route  POST /api/auth/login
const loginUser = studentLogin;

// @desc   Librarian login
// @route  POST /api/auth/librarian/login
const librarianLogin = asyncHandler(async (req, res) => {
    const rawEmail = String(req.body.email || "").trim();
    const rawStaffId = String(req.body.librarianId || req.body.staffId || "").trim();
    const { password } = req.body;

    if (!rawEmail || !rawStaffId || !password) {
        if (password) await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    const cleanEmail = rawEmail.toLowerCase();
    const cleanStaffId = rawStaffId.toUpperCase();

    // Query strictly for librarian role with exact email
    const user = await User.findOne({ email: cleanEmail, role: "librarian" }).select("+password");

    if (!user) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    // Exact staff ID check: one exact comparison after trim and uppercase
    const userStaffId = String(user.librarianId || "").trim().toUpperCase();
    if (!userStaffId || userStaffId !== cleanStaffId) {
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    // Reveal suspended status only after valid password and staffId match
    if (user.accountStatus === "suspended") {
        return res.status(403).json({
            success: false,
            message: "Account is suspended. Please contact library administration."
        });
    }

    // Trigger sign-in alert email
    try {
        const emailEventService = require("../services/emailEventService");
        emailEventService.onUserLogin(user, {
            time: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "full", timeStyle: "medium" }),
            device: req.headers["user-agent"] || "Web Browser",
            ip: req.ip || "127.0.0.1",
        }).catch((e) => console.warn("Sign-in notification warning:", e.message));
    } catch (notifyErr) { }

    res.json({
        success: true,
        data: {
            _id: user._id,
            name: user.name,
            email: user.email,
            librarianId: user.librarianId,
            role: user.role,
            token: generateToken(user),
        },
    });
});

// @desc   Admin login
// @route  POST /api/auth/admin/login
const adminLogin = asyncHandler(async (req, res) => {
    const rawEmail = String(req.body.email || "").trim();
    const rawStaffId = String(req.body.adminId || req.body.staffId || "").trim();
    const { password } = req.body;

    if (!rawEmail || !rawStaffId || !password) {
        if (password) await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    const cleanEmail = rawEmail.toLowerCase();
    const cleanStaffId = rawStaffId.toUpperCase();

    // Query strictly for admin role with exact email
    const user = await User.findOne({ email: cleanEmail, role: "admin" }).select("+password");

    if (!user) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    // Exact staff ID check: one exact comparison after trim and uppercase
    const userStaffId = String(user.adminId || "").trim().toUpperCase();
    if (!userStaffId || userStaffId !== cleanStaffId) {
        return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    // Reveal suspended status only after valid password and staffId match
    if (user.accountStatus === "suspended") {
        return res.status(403).json({
            success: false,
            message: "Account is suspended. Please contact system owner."
        });
    }

    // Trigger sign-in alert email
    try {
        const emailEventService = require("../services/emailEventService");
        emailEventService.onUserLogin(user, {
            time: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "full", timeStyle: "medium" }),
            device: req.headers["user-agent"] || "Web Browser",
            ip: req.ip || "127.0.0.1",
        }).catch((e) => console.warn("Sign-in notification warning:", e.message));
    } catch (notifyErr) { }

    res.json({
        success: true,
        data: {
            _id: user._id,
            name: user.name,
            email: user.email,
            adminId: user.adminId,
            role: user.role,
            token: generateToken(user),
        },
    });
});

// @desc   Complete student onboarding & genre quiz (for Google users or incomplete accounts)
// @route  POST /api/auth/complete-onboarding
const completeOnboarding = asyncHandler(async (req, res) => {
    const { name, usn, dob, password, confirmPassword, mobile, branch, department, college, semester, preferredName, bio, quizAnswers } = req.body;

    if (!usn || !String(usn).trim()) {
        res.status(400);
        throw new Error("USN is required to complete student registration");
    }

    const cleanUsn = normalizeUsn(usn);
    if (!cleanUsn) {
        res.status(400);
        throw new Error("A valid USN is required to complete student registration");
    }

    const normDob = dob ? normalizeDob(dob) : null;
    if (!normDob) {
        res.status(400);
        throw new Error("A valid date of birth is required to verify and protect your USN.");
    }

    if (password && confirmPassword && password !== confirmPassword) {
        res.status(400);
        throw new Error("Password and confirm password do not match");
    }

    // Determine target user from protect middleware or token/email/googleId in body
    let user = req.user;
    if (!user && req.body.email) {
        user = await User.findOne({ email: req.body.email.toLowerCase().trim() });
    } else if (!user && req.body.googleId) {
        user = await User.findOne({ googleId: req.body.googleId });
    }

    // Check if USN is already claimed by an existing account
    const existingUsnUser = await User.findOne({ usn: cleanUsn });
    if (existingUsnUser && (!user || existingUsnUser._id.toString() !== user._id.toString())) {
        // A different account is attempting to claim this USN!
        // Requirement 3: If a student attempts to claim an already-registered USN,
        // compare the submitted DOB against the existing record through a secure verification process.
        // If DOB does not match, reject the claim.
        // Do not reveal another student's private DOB in error messages or API responses.
        // Do not allow a new Google account to bypass existing USN ownership.

        if (!existingUsnUser.dob) {
            // Legacy record without DOB: cannot claim without existing account authentication
            res.status(403);
            throw new Error(`USN '${cleanUsn}' is already registered to another account. Please sign in to your existing account.`);
        }

        const existingDobNorm = normalizeDob(existingUsnUser.dob);
        if (!compareDobs(existingDobNorm, normDob)) {
            res.status(403);
            throw new Error(`USN '${cleanUsn}' is already registered. The date of birth provided does not match our records.`);
        }

        // DOB MATCHES! The student has proven ownership of the USN via verified DOB.
        // Link the Google account to the existing student record
        if (user && user._id.toString() !== existingUsnUser._id.toString()) {
            if (user.googleId && !existingUsnUser.googleId) {
                existingUsnUser.googleId = user.googleId;
            }
            // Remove the temporary incomplete user document so no duplicate exists
            if (!user.registrationCompleted) {
                await User.deleteOne({ _id: user._id }).catch(() => { });
            }
            user = existingUsnUser;
        } else {
            user = existingUsnUser;
        }
    }

    if (!user) {
        const email = (req.body.email || "").toLowerCase().trim();
        if (!email) {
            res.status(401);
            throw new Error("User account not found or not authenticated");
        }
        const userPassword = (password && typeof password === "string" && password.trim().length >= 6)
            ? password.trim()
            : (Math.random().toString(36).slice(-10) + "A1!Aa");

        user = await User.create({
            name: sanitizeDisplayName(req.body.name) || (cleanUsn || email.split("@")[0]),
            email: email,
            password: userPassword,
            googleId: req.body.googleId || null,
            role: "student",
            registrationCompleted: false,
            quizCompleted: false,
            onboardingStep: "details",
            preferences: { genres: [], authors: [], subjects: [] },
        });
    }

    // Evaluate required quiz
    if (!quizAnswers) {
        res.status(400);
        throw new Error("Please complete the required student genre quiz to finish onboarding");
    }

    const quizEval = evaluateQuizSubmission(quizAnswers);
    if (!quizEval.valid) {
        res.status(400);
        throw new Error(quizEval.error || "Please answer all 6 questions in the student quiz");
    }

    const cleanBranch = (branch || department || user.branch || "").trim();
    const cleanCollege = (college || user.college || "Malnad college of engineering").trim();
    const cleanSemester = (semester || user.semester || "Sixth").trim();

    // Update profile
    if (name && name.trim() && name.trim().length >= 2) {
        user.name = sanitizeDisplayName(name);
    }
    user.usn = cleanUsn;

    // Critical Requirement 3: Never overwrite an existing verified DOB during subsequent login or profile updates.
    if (!user.dob && normDob) {
        user.dob = normDob;
    }

    // Separate BookNexus password creation
    if (password && typeof password === "string" && password.trim().length >= 6) {
        user.password = password.trim();
    }
    if (preferredName) user.preferredName = String(preferredName).trim();
    if (bio) user.bio = String(bio).trim();
    if (mobile) user.mobile = String(mobile).trim();
    if (cleanBranch) user.branch = cleanBranch;
    user.college = cleanCollege;
    user.semester = cleanSemester;
    user.quizAnswers = quizAnswers;
    user.quizCompleted = true;
    user.preferences = {
        genres: quizEval.genres,
        authors: user.preferences?.authors || [],
        subjects: cleanBranch ? [cleanBranch] : (user.preferences?.subjects || []),
    };
    user.registrationCompleted = true;
    user.onboardingStep = "completed";

    // Handle simultaneous duplicate USN registration gracefully
    try {
        await user.save();
    } catch (saveErr) {
        if (saveErr.code === 11000) {
            res.status(409);
            throw new Error(`USN '${cleanUsn}' was just claimed by another registration request. Please sign in.`);
        }
        throw saveErr;
    }

    // Dispatch welcome email
    try {
        const emailEventService = require("../services/emailEventService");
        emailEventService.onUserRegistered(user).catch(() => { });
    } catch (e) { }

    res.json({
        success: true,
        message: "Student onboarding completed successfully! Welcome to BookNexus.",
        data: {
            _id: user._id,
            name: user.name,
            email: user.email,
            usn: user.usn,
            dob: user.dob || "",
            role: user.role,
            branch: user.branch,
            college: user.college,
            semester: user.semester,
            registrationCompleted: user.registrationCompleted,
            quizCompleted: user.quizCompleted,
            preferredName: user.preferredName,
            bio: user.bio,
            preferences: user.preferences,
            token: generateToken(user),
        },
    });
});

// @desc   Get current logged-in user's profile
// @route  GET /api/auth/me
const getMe = asyncHandler(async (req, res) => {
    res.json({ success: true, data: req.user });
});

// @desc   Update user general preferences
// @route  PUT /api/auth/preferences
const updatePreferences = asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id);
    if (!user) {
        res.status(404);
        throw new Error("User not found");
    }
    const sanitizeStringArray = (v) =>
        Array.isArray(v)
            ? v.map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 20)
            : null;
    const incoming = (req.body && req.body.preferences) || {};
    user.preferences = {
        genres:   sanitizeStringArray(incoming.genres)   ?? (user.preferences ? user.preferences.genres   : undefined),
        authors:  sanitizeStringArray(incoming.authors)  ?? (user.preferences ? user.preferences.authors  : undefined),
        subjects: sanitizeStringArray(incoming.subjects) ?? (user.preferences ? user.preferences.subjects : undefined),
    };
    await user.save();
    res.json({ success: true, data: user.preferences });
});

// @desc   Get user email notification preferences
// @route  GET /api/auth/email-preferences
const getEmailPreferences = asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id);
    if (!user) {
        res.status(404);
        throw new Error("User not found");
    }
    res.json({
        success: true,
        data: user.emailPreferences || {
            rentalUpdates: true,
            dueReminders: true,
            announcements: true,
            readingUpdates: true,
            promotional: false,
        },
        nonDisableable: [
            { category: "security", label: "Security & Account Access Alerts", explanation: "Mandatory security notices for sign-ins, profile updates, and unverified access." },
            { category: "transactional", label: "Payment & Fine Receipts", explanation: "Legally required audit receipts for university financial records." },
        ],
    });
});

// @desc   Update user email notification preferences
// @route  PUT /api/auth/email-preferences
const updateEmailPreferences = asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id);
    if (!user) {
        res.status(404);
        throw new Error("User not found");
    }
    const { rentalUpdates, dueReminders, announcements, readingUpdates, promotional } = req.body || {};

    user.emailPreferences = {
        rentalUpdates: typeof rentalUpdates === "boolean" ? rentalUpdates : (user.emailPreferences?.rentalUpdates ?? true),
        dueReminders: typeof dueReminders === "boolean" ? dueReminders : (user.emailPreferences?.dueReminders ?? true),
        announcements: typeof announcements === "boolean" ? announcements : (user.emailPreferences?.announcements ?? true),
        readingUpdates: typeof readingUpdates === "boolean" ? readingUpdates : (user.emailPreferences?.readingUpdates ?? true),
        promotional: typeof promotional === "boolean" ? promotional : (user.emailPreferences?.promotional ?? false),
    };

    await user.save();

    try {
        const emailEventService = require("../services/emailEventService");
        emailEventService.onProfileUpdated(user, {
            changeSummary: "Email notification preferences updated",
        }).catch(() => { });
    } catch (e) { }

    res.json({
        success: true,
        message: "Email notification preferences updated successfully",
        data: user.emailPreferences,
    });
});

// @desc   Logout user / invalidate session across all devices via tokenVersion bump
// @route  POST /api/auth/logout
const logoutUser = asyncHandler(async (req, res) => {
    const updatedUser = await User.findByIdAndUpdate(
        req.user._id,
        { $inc: { tokenVersion: 1 } },
        { new: true }
    );
    try {
        // req.user is guaranteed by the protect middleware on this route.
        // We never look up a user from req.body to prevent unauthenticated
        // logout-notification requests for arbitrary email addresses.
        const userToNotify = updatedUser || req.user;
        if (userToNotify) {
            const emailEventService = require("../services/emailEventService");
            emailEventService.onUserLogout(userToNotify, {
                time: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "full", timeStyle: "medium" }),
                device: req.headers["user-agent"] || "Web Browser",
                ip: req.ip || "127.0.0.1",
            }).catch((e) => console.warn("Logout notification warning:", e.message));
        }
    } catch (e) { }

    res.json({ success: true, message: "Logged out successfully" });
});

// @desc   Verify role eligibility (Retired - 410 Gone)
// @route  POST /api/auth/verify-role-eligibility
const verifyRoleEligibility = asyncHandler(async (req, res) => {
    return res.status(410).json({
        success: false,
        message: "Endpoint retired. Role-specific authentication routes handle credentials securely.",
    });
});

// @desc   Three-factor role login (Retired)
// @route  POST /api/auth/role-login
const roleLogin = asyncHandler(async (req, res) => {
    return res.status(410).json({
        success: false,
        message: "Endpoint retired. Use role-specific login routes: /api/auth/student/login, /api/auth/librarian/login, or /api/auth/admin/login."
    });
});

// @desc   Legacy Step 1 Registration (Retired)
// @route  POST /api/auth/register-step1
const registerStep1 = asyncHandler(async (req, res) => {
    return res.status(403).json({
        success: false,
        message: "Endpoint retired. Please register via /api/auth/student/register/start.",
    });
});

// @desc   Step 2 — About You & Quiz (Preferred Name, Bio, Quiz Answers)
// @route  POST /api/auth/register-step2
const registerStep2 = asyncHandler(async (req, res) => {
    const { preferredName, bio, quizAnswers } = req.body;

    // Must be authenticated via protectOnboarding
    const user = req.user;
    if (!user) {
        res.status(401);
        throw new Error("Not authorized, onboarding token required");
    }

    // 1. Preferred name (max 40, no HTML brackets)
    if (preferredName !== undefined && String(preferredName).trim() !== "") {
        const nickCheck = validateSafeProfileField(preferredName, "Preferred name", { min: 1, max: 40, required: true });
        if (!nickCheck.valid) {
            res.status(400);
            throw new Error(nickCheck.message);
        }
        user.preferredName = nickCheck.value;
    } else {
        user.preferredName = user.name ? user.name.split(" ")[0].slice(0, 40) : "Reader";
    }

    // 2. Tell us about yourself (Bio, max 300, no HTML brackets)
    if (bio !== undefined) {
        const bioCheck = validateSafeProfileField(bio, "Bio", { min: 0, max: 300, required: false });
        if (!bioCheck.valid) {
            res.status(400);
            throw new Error(bioCheck.message);
        }
        user.bio = bioCheck.value;
    }

    // 3. Reading-interest quiz
    if (quizAnswers) {
        const quizEval = evaluateQuizSubmission(quizAnswers);
        if (!quizEval.valid) {
            res.status(400);
            throw new Error(quizEval.error || "Please complete all 6 questions in the student quiz.");
        }
        user.preferences = {
            genres: quizEval.genres || [],
            authors: [],
            subjects: user.branch ? [user.branch] : [],
        };
        user.quizAnswers = quizAnswers;
        user.quizCompleted = true;
    }

    user.registrationCompleted = true;
    user.onboardingStep = "completed";
    await user.save();

    // Trigger welcome email asynchronously
    try {
        const emailEventService = require("../services/emailEventService");
        emailEventService.onUserRegistered(user).catch((e) => console.warn("Welcome email note:", e.message));
    } catch (error) { }

    const token = generateToken(user);
    res.json({
        success: true,
        message: "Registration completed successfully.",
        data: {
            _id: user._id,
            name: user.name,
            email: user.email,
            usn: user.usn,
            dob: user.dob || "",
            role: user.role,
            branch: user.branch || "",
            college: user.college || "",
            semester: user.semester || "",
            preferredName: user.preferredName,
            bio: user.bio || "",
            preferences: user.preferences,
            registrationCompleted: true,
            quizCompleted: true,
            onboardingStep: "completed",
            token,
        },
    });
});
// @desc   Check student email eligibility with privacy masking
// @route  POST /api/auth/student/check-email
const checkEmail = asyncHandler(async (req, res) => {
    const rawEmail = ((req.body && (req.body.email || req.body.identifier)) || "").toString().trim().toLowerCase();
    if (!rawEmail) {
        return res.status(400).json({ success: false, message: "Email address is required." });
    }
    const cleanEmail = rawEmail;

    // 1. Check if student user already exists (strictly students to prevent staff account enumeration)
    const existing = await User.findOne({ email: cleanEmail, role: "student" });
    if (existing) {
        return res.json({
            success: true,
            status: "existing",
            message: "An account already exists for this email.",
            maskedEmail: maskEmail(existing.email),
            maskedUsn: maskUsn(existing.usn),
        });
    }

    // 2. Check CollegeStudent roster
    const CollegeStudent = require("../models/collegeStudent");
    const roster = await CollegeStudent.findOne({ email: cleanEmail, active: true });
    if (!roster) {
        return res.json({
            success: true,
            status: "not_eligible",
            message: "This email is not found on the college roster. Please contact your college administrator.",
        });
    }

    // 3. Check if roster record is already claimed by an active user
    if (roster.claimedBy) {
        const claimant = await User.findById(roster.claimedBy);
        if (claimant) {
            return res.json({
                success: true,
                status: "existing",
                message: "An account already exists for this student record.",
                maskedEmail: maskEmail(roster.email),
                maskedUsn: maskUsn(roster.usn),
            });
        }
    }

    // Eligible for new student registration
    return res.json({
        success: true,
        status: "new_eligible",
        message: "Eligible for registration",
        maskedEmail: maskEmail(roster.email),
        maskedUsn: maskUsn(roster.usn),
    });
});

function validatePasswordRules(pw) {
    if (!pw || typeof pw !== "string") return "Password is required.";
    if (pw.length < 8 || pw.length > 64) return "Password must be between 8 and 64 characters.";
    if (!/[A-Z]/.test(pw)) return "Password must contain at least one uppercase letter.";
    if (!/[a-z]/.test(pw)) return "Password must contain at least one lowercase letter.";
    if (!/[0-9]/.test(pw)) return "Password must contain at least one number.";
    if (!/[^A-Za-z0-9]/.test(pw)) return "Password must contain at least one special character.";
    if (/\s/.test(pw)) return "Password must not contain spaces.";
    return null;
}

// @desc   Request 6-digit OTP for Forgot Password (Retired)
// @route  POST /api/auth/forgot-password/request-otp, POST /api/auth/forgot-password
const forgotPasswordRequestOtp = asyncHandler(async (req, res) => {
    return res.status(410).json({
        success: false,
        message: "Endpoint retired. Please use /api/auth/student/forgot-password.",
    });
});

// @desc   Verify 6-digit OTP for Forgot Password (Retired)
// @route  POST /api/auth/forgot-password/verify-otp
const forgotPasswordVerifyOtp = asyncHandler(async (req, res) => {
    return res.status(410).json({
        success: false,
        message: "Endpoint retired. Please use /api/auth/student/reset-password.",
    });
});

// @desc   Reset Password with verified OTP (Retired)
// @route  POST /api/auth/forgot-password/reset-password, POST /api/auth/reset-password
const forgotPasswordReset = asyncHandler(async (req, res) => {
    return res.status(410).json({
        success: false,
        message: "Endpoint retired. Please use /api/auth/student/reset-password.",
    });
});

// @desc   Get current onboarding status and prefilled profile details
// @route  GET /api/auth/onboarding/status
const getOnboardingStatus = asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) {
        res.status(401);
        throw new Error("Not authorized, onboarding token required");
    }

    res.json({
        success: true,
        data: {
            onboardingStep: user.onboardingStep || "quiz",
            name: user.name || "",
            email: user.email || "",
            usn: user.usn || "",
            dob: user.dob || "",
            branch: user.branch || "",
            college: user.college || "",
            semester: user.semester || "",
            preferredName: user.preferredName || "",
            bio: user.bio || "",
        },
    });
});

module.exports = {
    checkEmail,
    maskEmail,
    maskUsn,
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
    completeOnboarding,
    getMe,
    updatePreferences,
    getEmailPreferences,
    updateEmailPreferences,
    logoutUser,
    forgotPasswordRequestOtp,
    forgotPasswordVerifyOtp,
    forgotPasswordReset,
};
