const mongoose = require("mongoose");

const auditLogSchema = new mongoose.Schema(
    {
        actor: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        target: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        action: {
            type: String,
            required: true,
        },
        changes: {
            type: Object,
            default: {},
        },
        ip: {
            type: String,
            default: "",
        },
    },
    { timestamps: true }
);

module.exports =
    mongoose.models.AuditLog ||
    mongoose.model("AuditLog", auditLogSchema);
