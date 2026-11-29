const mongoose = require("mongoose");

const otpRateLimitSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
        },
        purpose: {
            type: String,
            required: true,
        },
        sendCount: {
            type: Number,
            default: 0,
        },
        lastSentAt: {
            type: Date,
            default: null,
        },
        failedAttempts: {
            type: Number,
            default: 0,
        },
        isLocked: {
            type: Boolean,
            default: false,
        },
        expiresAt: {
            type: Date,
            required: true,
            expires: 0, // MongoDB TTL index auto-deletes when expiresAt timestamp arrives (now + 1h)
        },
    },
    { timestamps: true }
);

otpRateLimitSchema.index({ email: 1, purpose: 1 }, { unique: true });

module.exports =
    mongoose.models.OtpRateLimit ||
    mongoose.model("OtpRateLimit", otpRateLimitSchema);
