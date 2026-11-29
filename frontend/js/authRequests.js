/**
 * BookNexus Authentication Request Builders and Endpoint Mapping
 * Strictly enforces API contract payload shapes across frontend and tests.
 */

export const ENDPOINTS = {
    STUDENT_LOGIN: "/api/auth/student/login",
    STUDENT_REGISTER_START: "/api/auth/student/register/start",
    STUDENT_REGISTER_VERIFY: "/api/auth/student/register/verify",
    STUDENT_REGISTER_COMPLETE: "/api/auth/register-step2",
    STUDENT_GOOGLE: "/api/auth/student/google",
    STUDENT_GOOGLE_CONFIRM: "/api/auth/student/google/confirm-number",
    STUDENT_GOOGLE_COMPLETE_ONBOARDING: "/api/auth/complete-onboarding",
    STUDENT_FORGOT_PASSWORD: "/api/auth/student/forgot-password",
    STUDENT_RESET_PASSWORD: "/api/auth/student/reset-password",
    LIBRARIAN_LOGIN: "/api/auth/librarian/login",
    ADMIN_LOGIN: "/api/auth/admin/login",
    SET_PASSWORD: "/api/auth/set-password",
    AUTH_ME: "/api/auth/me",
};

export function buildStudentLoginPayload(email, password) {
    return {
        email: String(email || "").trim().toLowerCase(),
        password: String(password || ""),
    };
}

export function buildRegisterStartPayload(email, usn) {
    return {
        email: String(email || "").trim().toLowerCase(),
        usn: String(usn || "").trim().toUpperCase(),
    };
}

export function buildRegisterVerifyPayload(params = {}) {
    return {
        email: String(params.email || "").trim().toLowerCase(),
        usn: String(params.usn || "").trim().toUpperCase(),
        code: String(params.code || "").trim(),
        name: String(params.name || "").trim(),
        dob: String(params.dob || "").trim(),
        password: String(params.password || ""),
    };
}

export function buildRegisterCompletePayload(preferredName, bio, quizAnswers) {
    return {
        preferredName: String(preferredName || "").trim(),
        bio: String(bio || "").trim(),
        quizAnswers: quizAnswers || { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["a"], 4: ["b"], 5: ["c"] },
    };
}

export function buildGoogleAuthPayload(credential) {
    return {
        credential: String(credential || "").trim(),
    };
}

export function buildGoogleConfirmNumberPayload(challengeId, secret, selectedNumber) {
    return {
        challengeId: String(challengeId || "").trim(),
        secret: String(secret || "").trim(),
        selectedNumber: parseInt(selectedNumber, 10),
    };
}

export function buildGoogleCompleteOnboardingPayload(params = {}) {
    return {
        name: String(params.name || "").trim(),
        usn: String(params.usn || "").trim().toUpperCase(),
        dob: String(params.dob || "").trim(),
        preferredName: String(params.preferredName || "").trim(),
        bio: String(params.bio || "").trim(),
        quizAnswers: params.quizAnswers || { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["a"], 4: ["b"], 5: ["c"] },
    };
}

export function buildStudentForgotPasswordPayload(email) {
    return {
        email: String(email || "").trim().toLowerCase(),
    };
}

export function buildStudentResetPasswordPayload(email, code, newPassword) {
    return {
        email: String(email || "").trim().toLowerCase(),
        code: String(code || "").trim(),
        password: String(newPassword || ""),
        newPassword: String(newPassword || ""),
    };
}

export function buildLibrarianLoginPayload(email, librarianId, password) {
    return {
        email: String(email || "").trim().toLowerCase(),
        librarianId: String(librarianId || "").trim(),
        password: String(password || ""),
    };
}

export function buildAdminLoginPayload(email, adminId, password) {
    return {
        email: String(email || "").trim().toLowerCase(),
        adminId: String(adminId || "").trim(),
        password: String(password || ""),
    };
}

export function buildSetPasswordPayload(token, newPassword) {
    return {
        token: String(token || "").trim(),
        password: String(newPassword || ""),
        newPassword: String(newPassword || ""),
    };
}

const AuthRequests = {
    ENDPOINTS,
    buildStudentLoginPayload,
    buildRegisterStartPayload,
    buildRegisterVerifyPayload,
    buildRegisterCompletePayload,
    buildGoogleAuthPayload,
    buildGoogleConfirmNumberPayload,
    buildGoogleCompleteOnboardingPayload,
    buildStudentForgotPasswordPayload,
    buildStudentResetPasswordPayload,
    buildLibrarianLoginPayload,
    buildAdminLoginPayload,
    buildSetPasswordPayload,
};

if (typeof globalThis !== "undefined") {
    globalThis.AuthRequests = AuthRequests;
}
if (typeof window !== "undefined") {
    window.AuthRequests = AuthRequests;
}

export default AuthRequests;
