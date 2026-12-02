const asyncHandler = require("express-async-handler");
const crypto = require("crypto");
const mongoose = require("mongoose");
const User = require("../models/user");
const AuditLog = require("../models/AuditLog");
const OneTimeCode = require("../models/OneTimeCode");
const { sha256 } = require("../utils/secure");
const otpGuard = require("../services/otpGuard");
const { sendRawEmail } = require("../services/emailService");

const SAFE_PROJECTION = [
    "_id",
    "name",
    "email",
    "role",
    "accountStatus",
    "usn",
    "librarianId",
    "adminId",
    "department",
    "year",
    "section",
    "preferredName",
    "registrationCompleted",
    "createdAt",
    "lastLoginAt",
].join(" ");

const ALLOWED_UPDATE_FIELDS = new Set([
    "name",
    "department",
    "year",
    "section",
    "preferredName",
]);

// 5.1 GET /api/admin/users
const getUsers = asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const query = {};

    if (req.query.role && ["student", "librarian", "admin"].includes(req.query.role)) {
        query.role = req.query.role;
    }
    if (req.query.status && ["active", "suspended"].includes(req.query.status)) {
        query.accountStatus = req.query.status;
    }

    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q) {
        const sanitized = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const rx = new RegExp(sanitized, "i");
        query.$or = [
            { name: rx },
            { email: rx },
            { usn: rx },
            { librarianId: rx },
            { adminId: rx },
        ];
    }

    const [total, users] = await Promise.all([
        User.countDocuments(query),
        User.find(query)
            .select(SAFE_PROJECTION)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
    ]);

    return res.status(200).json({
        success: true,
        count: users.length,
        total,
        page,
        totalPages: Math.ceil(total / limit) || 1,
        users,
    });
});

// 5.2 PUT /api/admin/users/:id
const updateUser = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: "Invalid user ID format." });
    }

    const target = await User.findById(id);
    if (!target) {
        return res.status(404).json({ success: false, message: "User not found." });
    }

    // Admins cannot edit other admins or themselves via user management
    if (target.role === "admin" || target._id.equals(req.user._id)) {
        return res.status(403).json({
            success: false,
            message: "Admin accounts cannot be modified via user management.",
        });
    }

    const updates = req.body || {};
    const updateKeys = Object.keys(updates);
    if (updateKeys.length === 0) {
        return res.status(400).json({ success: false, message: "No update fields provided." });
    }

    for (const key of updateKeys) {
        if (!ALLOWED_UPDATE_FIELDS.has(key)) {
            return res.status(400).json({
                success: false,
                message: `Field '${key}' cannot be modified.`,
            });
        }
    }

    // Apply valid fields
    for (const key of updateKeys) {
        target[key] = updates[key];
    }
    await target.save();

    // Log the change
    await AuditLog.create({
        actor: req.user._id,
        target: target._id,
        action: "UPDATE_USER",
        changes: updates,
        ip: req.ip || "",
    });

    const safeUser = await User.findById(target._id).select(SAFE_PROJECTION).lean();
    return res.status(200).json({
        success: true,
        message: "User updated successfully.",
        user: safeUser,
    });
});

// 5.3 PUT /api/admin/users/:id/status
const updateUserStatus = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { status } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: "Invalid user ID format." });
    }
    if (!status || !["active", "suspended"].includes(status)) {
        return res.status(400).json({
            success: false,
            message: "Invalid status. Allowed values are 'active' or 'suspended'.",
        });
    }

    const target = await User.findById(id);
    if (!target) {
        return res.status(404).json({ success: false, message: "User not found." });
    }

    // Cannot suspend or reactivate admin accounts or self
    if (target.role === "admin" || target._id.equals(req.user._id)) {
        return res.status(403).json({
            success: false,
            message: "Admin account status cannot be modified.",
        });
    }

    if (target.accountStatus === status) {
        return res.status(200).json({
            success: true,
            message: `User is already ${status}.`,
        });
    }

    const updateOps = { $set: { accountStatus: status } };
    if (status === "suspended") {
        // Invalidate all active tokens immediately
        updateOps.$inc = { tokenVersion: 1 };
    }

    await User.findByIdAndUpdate(target._id, updateOps);

    await AuditLog.create({
        actor: req.user._id,
        target: target._id,
        action: "UPDATE_STATUS",
        changes: { previous: target.accountStatus, current: status },
        ip: req.ip || "",
    });

    return res.status(200).json({
        success: true,
        message: `User account status updated to ${status}.`,
    });
});

// 5.4 POST /api/admin/librarians
const createLibrarian = asyncHandler(async (req, res) => {
    const body = req.body || {};
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const librarianId = String(body.librarianId || "").trim().toUpperCase();
    const department = String(body.department || "Library Administration").trim();

    if (!name || !email || !librarianId) {
        return res.status(400).json({
            success: false,
            message: "Name, email, and librarian ID are required.",
        });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, message: "Valid email address is required." });
    }
    if (!/^LIB-\d{3,}$/.test(librarianId)) {
        return res.status(400).json({
            success: false,
            message: "Librarian ID must follow format LIB-001 (e.g. LIB-002).",
        });
    }

    const existingEmail = await User.findOne({ email }).lean();
    if (existingEmail) {
        return res.status(400).json({ success: false, message: "A user with this email already exists." });
    }

    const existingId = await User.findOne({ librarianId }).lean();
    if (existingId) {
        return res.status(400).json({ success: false, message: "A librarian with this ID already exists." });
    }

    // Cryptographically random placeholder password; real password set via activation link
    const randomPassword = crypto.randomBytes(32).toString("base64");

    const newLibrarian = await User.create({
        name,
        email,
        librarianId,
        department,
        role: "librarian",
        accountStatus: "active",
        registrationCompleted: true,
        password: randomPassword,
        tokenVersion: 1,
    });

    // Create 24h setup token
    const setupTokenHex = crypto.randomBytes(32).toString("hex");
    await OneTimeCode.create({
        purpose: "reset",
        email,
        codeHash: sha256(setupTokenHex),
        meta: { kind: "setup", userId: newLibrarian._id },
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours
    });

    // Dispatch setup email in background
    (async () => {
        try {
            const clientOrigin = (process.env.CLIENT_URL || "").split(",").map(s => s.trim()).find(Boolean) || "https://booknexus-lemon.vercel.app";
            const setupUrl = `${clientOrigin}/#set-password=${setupTokenHex}`;
            await sendRawEmail({
                to: email,
                subject: "Welcome to BookNexus - Set Up Your Staff Account",
                html: `<p>Hello ${name},</p><p>You have been registered as a Librarian on BookNexus with Staff ID <strong>${librarianId}</strong>.</p><p>Please complete your account setup using the link below (valid for 24 hours):</p><p><a href="${setupUrl}">Set Account Password</a></p>`,
            });
        } catch (err) {
            console.warn("[AdminController] Librarian invite email error:", err.message);
        }
    })();

    await AuditLog.create({
        actor: req.user._id,
        target: newLibrarian._id,
        action: "CREATE_LIBRARIAN",
        changes: { email, librarianId, name, department },
        ip: req.ip || "",
    });

    const safeLibrarian = await User.findById(newLibrarian._id).select(SAFE_PROJECTION).lean();
    return res.status(201).json({
        success: true,
        message: "Librarian created successfully. Account setup link dispatched.",
        librarian: safeLibrarian,
    });
});

// 5.5 POST /api/admin/users/:id/send-reset
const sendUserReset = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: "Invalid user ID format." });
    }

    const target = await User.findById(id);
    if (!target) {
        return res.status(404).json({ success: false, message: "User not found." });
    }

    if (target.role === "admin") {
        return res.status(400).json({
            success: false,
            message: "Password reset links cannot be dispatched to admin accounts.",
        });
    }

    // Invalidate prior setup tokens for this user
    await OneTimeCode.deleteMany({ "meta.userId": target._id, purpose: "reset", "meta.kind": "setup" });

    const resetTokenHex = crypto.randomBytes(32).toString("hex");
    await OneTimeCode.create({
        purpose: "reset",
        email: target.email,
        codeHash: sha256(resetTokenHex),
        meta: { kind: "setup", userId: target._id },
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
    });

    (async () => {
        try {
            const clientOrigin = (process.env.CLIENT_URL || "").split(",").map(s => s.trim()).find(Boolean) || "https://booknexus-lemon.vercel.app";
            const resetUrl = `${clientOrigin}/#set-password=${resetTokenHex}`;
            await sendRawEmail({
                to: target.email,
                subject: "BookNexus Password Reset Instructions",
                html: `<p>Hello ${target.name},</p><p>An administrator has dispatched a password reset link for your BookNexus account. The link is valid for 1 hour:</p><p><a href="${resetUrl}">Reset Your Password</a></p>`,
            });
        } catch (err) {
            console.warn("[AdminController] Reset dispatch error:", err.message);
        }
    })();

    await AuditLog.create({
        actor: req.user._id,
        target: target._id,
        action: "DISPATCH_PASSWORD_RESET",
        changes: { email: target.email, role: target.role },
        ip: req.ip || "",
    });

    return res.status(200).json({
        success: true,
        message: "Password reset link dispatched to user's email.",
    });
});

// 5.6 POST /api/admin/registration-locks/clear
const clearRegistrationLock = asyncHandler(async (req, res) => {
    const email = String((req.body && req.body.email) || "").trim().toLowerCase();
    const purpose = String((req.body && req.body.purpose) || "register").trim();

    if (!email || !email.includes("@")) {
        return res.status(400).json({ success: false, message: "A valid email is required." });
    }
    if (!req.user || !req.user._id) {
        return res.status(401).json({ success: false, message: "Admin authentication required." });
    }

    await otpGuard.clearRegistrationLock(email, purpose);

    // Write audit log - must NOT swallow errors
    await AuditLog.create({
        actor: req.user._id,
        target: null,
        action: "CLEAR_REGISTRATION_LOCK",
        changes: { email, purpose },
        ip: req.ip || "",
    });

    return res.status(200).json({
        success: true,
        message: `Registration lock cleared for ${email}.`,
    });
});

// 5.7 GET /api/admin/audit-logs
const getAuditLogs = asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const [total, logs] = await Promise.all([
        AuditLog.countDocuments({}),
        AuditLog.find({})
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate("actor", "name email role")
            .populate("target", "name email role")
            .lean(),
    ]);

    return res.status(200).json({
        success: true,
        count: logs.length,
        total,
        page,
        totalPages: Math.ceil(total / limit) || 1,
        logs,
    });
});

module.exports = {
    getUsers,
    updateUser,
    updateUserStatus,
    createLibrarian,
    sendUserReset,
    clearRegistrationLock,
    getAuditLogs,
};
