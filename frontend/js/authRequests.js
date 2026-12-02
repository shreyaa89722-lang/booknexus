/**
 * BookNexus Authentication Request Builders and Endpoint Mapping
 * Strictly enforces API contract payload shapes across frontend and tests.
 *
 * UMD wrapper: works as a plain <script>, as CommonJS (Node tests), and as an
 * ES module import (Node dynamic import in testFrontendContract.js).
 */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    // CommonJS / Node.js
    module.exports = factory();
  } else if (typeof define === "function" && define.amd) {
    // AMD
    define(factory);
  } else {
    // Browser global
    root.AuthRequests = factory();
    root.nxEscapeHtml = root.AuthRequests.escapeHtml;
  }
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var ENDPOINTS = {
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

  function buildStudentLoginPayload(email, password) {
    return {
      email: String(email || "").trim().toLowerCase(),
      password: String(password || ""),
    };
  }

  function buildRegisterStartPayload(email, usn) {
    return {
      email: String(email || "").trim().toLowerCase(),
      usn: String(usn || "").trim().toUpperCase(),
    };
  }

  function buildRegisterVerifyPayload(params) {
    params = params || {};
    return {
      email: String(params.email || "").trim().toLowerCase(),
      usn: String(params.usn || "").trim().toUpperCase(),
      code: String(params.code || "").trim(),
      name: String(params.name || "").trim(),
      dob: String(params.dob || "").trim(),
      password: String(params.password || ""),
    };
  }

  function buildRegisterCompletePayload(preferredName, bio, quizAnswers) {
    return {
      preferredName: String(preferredName || "").trim(),
      bio: String(bio || "").trim(),
      quizAnswers: quizAnswers || { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["a"], 4: ["b"], 5: ["c"] },
    };
  }

  function buildGoogleAuthPayload(credential) {
    return {
      credential: String(credential || "").trim(),
    };
  }

  function buildGoogleConfirmNumberPayload(challengeId, secret, selectedNumber) {
    return {
      challengeId: String(challengeId || "").trim(),
      secret: String(secret || "").trim(),
      selectedNumber: parseInt(selectedNumber, 10),
    };
  }

  function buildGoogleCompleteOnboardingPayload(params) {
    params = params || {};
    return {
      name: String(params.name || "").trim(),
      usn: String(params.usn || "").trim().toUpperCase(),
      dob: String(params.dob || "").trim(),
      preferredName: String(params.preferredName || "").trim(),
      bio: String(params.bio || "").trim(),
      quizAnswers: params.quizAnswers || { 0: ["a"], 1: ["b"], 2: ["c"], 3: ["a"], 4: ["b"], 5: ["c"] },
    };
  }

  function buildStudentForgotPasswordPayload(email) {
    return {
      email: String(email || "").trim().toLowerCase(),
    };
  }

  function buildStudentResetPasswordPayload(email, code, newPassword) {
    return {
      email: String(email || "").trim().toLowerCase(),
      code: String(code || "").trim(),
      password: String(newPassword || ""),
      newPassword: String(newPassword || ""),
    };
  }

  function buildLibrarianLoginPayload(email, librarianId, password) {
    return {
      email: String(email || "").trim().toLowerCase(),
      librarianId: String(librarianId || "").trim(),
      password: String(password || ""),
    };
  }

  function buildAdminLoginPayload(email, adminId, password) {
    return {
      email: String(email || "").trim().toLowerCase(),
      adminId: String(adminId || "").trim(),
      password: String(password || ""),
    };
  }

  function buildSetPasswordPayload(token, newPassword) {
    return {
      token: String(token || "").trim(),
      password: String(newPassword || ""),
      newPassword: String(newPassword || ""),
    };
  }

  /**
   * Parses the set-password token from the URL hash fragment.
   * The backend emails links in the form:  <CLIENT_URL>/#set-password=<64-hex-token>
   * This function reads window.location.hash and returns the token string,
   * or null if the fragment does not contain a set-password parameter.
   *
   * @param {string} [hash] - Optional hash string (defaults to window.location.hash).
   * @returns {string|null}
   */
  function parseSetPasswordToken(hash) {
    var h = typeof hash === "string" ? hash : (typeof window !== "undefined" ? window.location.hash : "");
    // Strip leading '#'
    if (h.charAt(0) === "#") h = h.slice(1);
    var params = {};
    h.split("&").forEach(function (part) {
      var eq = part.indexOf("=");
      if (eq === -1) return;
      params[part.slice(0, eq)] = decodeURIComponent(part.slice(eq + 1));
    });
    return params["set-password"] || null;
  }

  function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value).replace(/[&<>"']/g, function (ch) {
      return (
        ch === "&" ? "&amp;" :
        ch === "<" ? "&lt;" :
        ch === ">" ? "&gt;" :
        ch === '"' ? "&quot;" :
        "&#39;"
      );
    });
  }

  var AuthRequests = {
    ENDPOINTS: ENDPOINTS,
    escapeHtml: escapeHtml,
    buildStudentLoginPayload: buildStudentLoginPayload,
    buildRegisterStartPayload: buildRegisterStartPayload,
    buildRegisterVerifyPayload: buildRegisterVerifyPayload,
    buildRegisterCompletePayload: buildRegisterCompletePayload,
    buildGoogleAuthPayload: buildGoogleAuthPayload,
    buildGoogleConfirmNumberPayload: buildGoogleConfirmNumberPayload,
    buildGoogleCompleteOnboardingPayload: buildGoogleCompleteOnboardingPayload,
    buildStudentForgotPasswordPayload: buildStudentForgotPasswordPayload,
    buildStudentResetPasswordPayload: buildStudentResetPasswordPayload,
    buildLibrarianLoginPayload: buildLibrarianLoginPayload,
    buildAdminLoginPayload: buildAdminLoginPayload,
    buildSetPasswordPayload: buildSetPasswordPayload,
    parseSetPasswordToken: parseSetPasswordToken,
  };

  return AuthRequests;
});
