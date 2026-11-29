const mongoose = require("mongoose");

const oneTimeCodeSchema = new mongoose.Schema(
    {
        purpose: {
            type: String,
            enum: ["register", "reset"],
            required: true,
            index: true,
        },
        email: {
            type: String,
            lowercase: true,
            trim: true,
            index: true,
        },
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        codeHash: {
            type: String,
            required: true,
        },
        meta: {
            type: Object,
            default: {},
        },
        attempts: {
            type: Number,
            default: 0,
        },
        maxAttempts: {
            type: Number,
            default: 5,
        },
        usedAt: {
            type: Date,
            default: null,
        },
        expiresAt: {
            type: Date,
            required: true,
            expires: 0, // MongoDB TTL index auto-deletes document when expiresAt timestamp arrives
        },
    },
    { timestamps: true }
);

module.exports =
    mongoose.models.OneTimeCode ||
    mongoose.model("OneTimeCode", oneTimeCodeSchema);
