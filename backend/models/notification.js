const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema(
    {
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        userEmail: { type: String, required: true, lowercase: true, trim: true },
        type: {
            type: String,
            enum: [
                "sign_in",
                "sign_out",
                "welcome",
                "book_buying",
                "pending",
                "accepted",
                "otp",
                "successfully_received",
                "penalty",
                "completed",
                "due_date_reminder",
                "overdue_notice",
                "new_book",
                "rental_request",
                "rental_rejected",
                "return_requested",
                "return_confirmed",
                "general"
            ],
            required: true
        },
        category: {
            type: String,
            enum: [
                "account",
                "rental_requests",
                "borrowing_returns",
                "due_dates",
                "overdue_penalties",
                "new_books",
                "general"
            ],
            default: "general"
        },
        title: { type: String, required: true },
        subject: { type: String, required: true },
        preview: { type: String, default: "" },
        html: { type: String, default: "" },
        meta: { type: Object, default: {} },
        actionUrl: { type: String, default: "" },
        relatedRental: { type: mongoose.Schema.Types.ObjectId, ref: "Rental", default: null },
        relatedBook: { type: mongoose.Schema.Types.ObjectId, ref: "Book", default: null },
        isRead: { type: Boolean, default: false },
        deliveryStatus: { type: String, enum: ["sent", "simulated", "failed"], default: "sent" },
        messageId: { type: String, default: null },
        idempotencyKey: { type: String, default: null }
    },
    { timestamps: true }
);

// Partial unique index: only indexes documents where idempotencyKey is an actual string.
// Documents with null, undefined, or missing idempotencyKey are never indexed,
// completely eliminating E11000 duplicate key errors on null.
notificationSchema.index(
    { idempotencyKey: 1 },
    {
        unique: true,
        partialFilterExpression: { idempotencyKey: { $type: "string" } }
    }
);

// Helper static method for safe idempotent notification creation
notificationSchema.statics.createIfNotExists = async function (data) {
    if (data.idempotencyKey) {
        const existing = await this.findOne({ idempotencyKey: data.idempotencyKey });
        if (existing) {
            return { notification: existing, duplicate: true };
        }
    }
    try {
        const created = await this.create(data);
        return { notification: created, duplicate: false };
    } catch (err) {
        if (err.code === 11000 && data.idempotencyKey) {
            const existing = await this.findOne({ idempotencyKey: data.idempotencyKey });
            return { notification: existing, duplicate: true };
        }
        throw err;
    }
};

module.exports = mongoose.model("Notification", notificationSchema);
