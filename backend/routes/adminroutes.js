const express = require("express");
const rateLimit = require("express-rate-limit");
const { protect, authorize } = require("../middleware/authMiddleware");
const {
    getUsers,
    updateUser,
    updateUserStatus,
    createLibrarian,
    sendUserReset,
    clearRegistrationLock,
    getAuditLogs,
} = require("../controllers/adminController");

const router = express.Router();

// Strict rate limiting on administrative actions
const adminActionLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "test" ? 1000 : 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: "Too many administrative requests. Please slow down." },
});

// All admin routes require authenticated session with 'admin' role
router.use(protect);
router.use(authorize("admin"));
router.use(adminActionLimiter);

// User management endpoints
router.get("/users", getUsers);
router.put("/users/:id", updateUser);
router.put("/users/:id/status", updateUserStatus);
router.post("/librarians", createLibrarian);
router.post("/users/:id/send-reset", sendUserReset);

// Security & Audit endpoints
router.post("/registration-locks/clear", clearRegistrationLock);
router.get("/audit-logs", getAuditLogs);

module.exports = router;
