const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const Transaction = require("../models/transaction");
const Rental = require("../models/rental");
const AuditLog = require("../models/AuditLog");
const emailEventService = require("../services/emailEventService");

const UTR_REGEX = /^[A-Za-z0-9]{6,32}$/;

async function writePaymentAudit({ actor, target, action, changes, ip }) {
  await AuditLog.create({
    actor,
    target: target || null,
    action,
    changes: changes || {},
    ip: ip || "",
  });
}

function isStaff(user) {
  return Boolean(user && (user.role === "librarian" || user.role === "admin"));
}

/**
 * @desc   Initiate a payment or fine settlement (server computes amount; ignores req.body.amount)
 * @route  POST /api/payments/initiate
 * @access Private (renter of the rental only)
 */
const initiatePayment = asyncHandler(async (req, res) => {
  const { rentalId, type, paymentMethod = "campus_counter_upi", note } = req.body || {};

  if (!rentalId || !mongoose.Types.ObjectId.isValid(rentalId)) {
    res.status(400);
    throw new Error("A valid rentalId is required");
  }

  const rental = await Rental.findById(rentalId).populate("book");
  if (!rental) {
    res.status(404);
    throw new Error("Associated rental not found");
  }

  if (String(rental.renter) !== String(req.user._id)) {
    res.status(403);
    throw new Error("Not authorized to initiate payment for this rental");
  }

  const resolvedType = type === "rental_fee" || type === "deposit_held" ? type : "fine_payment";
  let computedAmount = 0;

  if (resolvedType === "fine_payment") {
    computedAmount = Number(rental.penaltyAmount || 0);
    if (!Number.isFinite(computedAmount) || computedAmount <= 0) {
      res.status(400);
      throw new Error("No outstanding fine due on this rental");
    }
  } else {
    const bookFee = rental.book ? Number(rental.book.rentalPricePerWeek || 0) : 0;
    computedAmount = bookFee;
    if (!Number.isFinite(computedAmount) || computedAmount <= 0) {
      res.status(400);
      throw new Error("No payable rental fee or deposit found for this rental");
    }
  }

  const transactionRef =
    "TXN-" + Date.now().toString(16).toUpperCase() + "-" + Math.floor(1000 + Math.random() * 9000);

  const campusUpiId = (process.env.CAMPUS_UPI_ID || "").trim();
  const payeeName = (process.env.CAMPUS_UPI_PAYEE_NAME || "BookNexus Campus Library").trim();
  const isUpiConfigured = Boolean(
    campusUpiId &&
      !campusUpiId.includes("your_campus") &&
      !campusUpiId.includes("placeholder")
  );

  const paymentPurpose = resolvedType.replace(/_/g, " ");
  const upiUri = isUpiConfigured
    ? `upi://pay?pa=${encodeURIComponent(campusUpiId)}&pn=${encodeURIComponent(payeeName)}&am=${computedAmount.toFixed(2)}&tr=${encodeURIComponent(transactionRef)}&cu=INR&tn=${encodeURIComponent(`BookNexus ${paymentPurpose} ${transactionRef}`)}`
    : null;

  const bookId = rental.book ? rental.book._id : null;
  const txn = await Transaction.create({
    transactionRef,
    user: req.user._id,
    rental: rental._id,
    book: bookId,
    type: resolvedType,
    amount: computedAmount,
    refundedAmount: 0,
    currency: "INR",
    status: "initiated",
    paymentMethod,
    note: note ? String(note).slice(0, 200) : "",
    isVerified: false,
  });

  await writePaymentAudit({
    actor: req.user._id,
    target: req.user._id,
    action: "PAYMENT_INITIATED",
    changes: {
      transactionRef: txn.transactionRef,
      rentalId: rental._id,
      type: resolvedType,
      amount: computedAmount,
    },
    ip: req.ip,
  });

  emailEventService
    .queueEmailEvent({
      eventType: "payment.initiated",
      category: "transactional",
      recipient: req.user,
      relatedTransactionId: txn._id,
      relatedRentalId: rental._id,
      relatedBookId: bookId,
      templateName: "paymentInitiated",
      templateData: {
        transactionRef: txn.transactionRef,
        purpose: paymentPurpose,
        amount: txn.amount,
        bookTitle: rental.book ? rental.book.title : "Library Materials",
      },
      idempotencyKey: `payment.initiated:${txn.transactionRef}`,
    })
    .catch((e) => console.warn("Payment initiated notification note:", e.message));

  res.status(201).json({
    success: true,
    message: isUpiConfigured
      ? "Payment initiated. Please complete the UPI payment and submit the UTR."
      : "Payment initiated. Campus UPI ID is not configured; please settle at the campus library desk.",
    data: txn,
    isUpiConfigured,
    campusUpiId: isUpiConfigured ? campusUpiId : null,
    payeeName: isUpiConfigured ? payeeName : null,
    upiUri: upiUri || null,
  });
});

/**
 * @desc   Submit UPI UTR / Reference number by transaction owner
 * @route  POST /api/payments/submit-utr
 * @access Private (transaction owner only)
 */
const submitUtr = asyncHandler(async (req, res) => {
  const { transactionRef, utrNumber } = req.body || {};

  if (!transactionRef || typeof transactionRef !== "string") {
    res.status(400);
    throw new Error("Transaction reference is required");
  }

  const cleanUtr = typeof utrNumber === "string" ? utrNumber.trim() : "";
  if (!UTR_REGEX.test(cleanUtr)) {
    res.status(400);
    throw new Error("A valid UPI UTR / Reference number (6-32 alphanumeric characters) is required");
  }

  const existing = await Transaction.findOne({ transactionRef: transactionRef.trim() });
  if (!existing) {
    res.status(404);
    throw new Error("Transaction record not found");
  }

  if (String(existing.user) !== String(req.user._id)) {
    res.status(403);
    throw new Error("Not authorized to submit UTR for this transaction");
  }

  if (existing.isVerified || existing.status === "successful" || existing.status === "refunded") {
    res.status(400);
    throw new Error("Cannot submit UTR after a transaction has already been verified or refunded");
  }

  const txn = await Transaction.findOneAndUpdate(
    {
      _id: existing._id,
      user: req.user._id,
      isVerified: false,
      status: { $in: ["initiated", "pending", "rejected"] },
    },
    {
      $set: {
        gatewayReference: cleanUtr,
        status: "pending",
      },
    },
    { new: true }
  ).populate("book user");

  if (!txn) {
    res.status(400);
    throw new Error("Transaction could not be updated");
  }

  await writePaymentAudit({
    actor: req.user._id,
    target: txn.user ? txn.user._id : req.user._id,
    action: "PAYMENT_UTR_SUBMITTED",
    changes: {
      transactionRef: txn.transactionRef,
      amount: txn.amount,
    },
    ip: req.ip,
  });

  res.json({
    success: true,
    message: "UTR reference submitted successfully. Status updated to Pending Verification by librarian.",
    data: txn,
  });
});

/**
 * @desc   Server-side payment verification (Librarian / Admin only, atomic pending -> successful)
 * @route  POST /api/payments/verify
 * @access Private (Librarian / Admin)
 */
const verifyPayment = asyncHandler(async (req, res) => {
  if (!isStaff(req.user)) {
    res.status(403);
    throw new Error("Unauthorized: Only librarians or administrators can verify payments");
  }

  const { transactionRef, note } = req.body || {};
  if (!transactionRef || typeof transactionRef !== "string") {
    res.status(400);
    throw new Error("Transaction reference is required");
  }

  const txn = await Transaction.findOneAndUpdate(
    {
      transactionRef: transactionRef.trim(),
      status: "pending",
      isVerified: false,
    },
    {
      $set: {
        status: "successful",
        isVerified: true,
        verifiedAt: new Date(),
        verifiedBy: req.user._id,
        ...(note ? { note: String(note).slice(0, 200) } : {}),
      },
    },
    { new: true }
  ).populate("book user");

  if (!txn) {
    const existing = await Transaction.findOne({ transactionRef: transactionRef.trim() });
    if (!existing) {
      res.status(404);
      throw new Error("Transaction record not found");
    }
    res.status(400);
    throw new Error(`Cannot verify transaction in '${existing.status}' status`);
  }

  // Clear rental penaltyAmount ONLY by the verified amount (never blindly zero if partial)
  if (txn.rental && txn.type === "fine_payment") {
    await Rental.findOneAndUpdate(
      { _id: txn.rental },
      [
        {
          $set: {
            penaltyAmount: {
              $max: [0, { $subtract: [{ $ifNull: ["$penaltyAmount", 0] }, txn.amount] }],
            },
            penaltyPaid: {
              $add: [{ $ifNull: ["$penaltyPaid", 0] }, txn.amount],
            },
          },
        },
      ]
    );
  }

  await writePaymentAudit({
    actor: req.user._id,
    target: txn.user ? txn.user._id : null,
    action: "PAYMENT_VERIFIED",
    changes: {
      transactionRef: txn.transactionRef,
      rentalId: txn.rental || null,
      amount: txn.amount,
    },
    ip: req.ip,
  });

  if (txn.user) {
    await emailEventService.onPaymentSuccess(txn, txn.user, txn.book || {});
    await emailEventService.onTransactionReceipt(txn, txn.user, txn.book || {});
  }

  res.json({
    success: true,
    message: "Payment verified successfully by staff and official receipt dispatched",
    data: txn,
  });
});

/**
 * @desc   Reject payment (Librarian / Admin only, atomic pending -> rejected)
 * @route  POST /api/payments/reject
 * @access Private (Librarian / Admin)
 */
const rejectPayment = asyncHandler(async (req, res) => {
  if (!isStaff(req.user)) {
    res.status(403);
    throw new Error("Unauthorized: Only librarians or administrators can reject payments");
  }

  const { transactionRef, reason } = req.body || {};
  if (!transactionRef || typeof transactionRef !== "string") {
    res.status(400);
    throw new Error("Transaction reference is required");
  }

  const rejectionReason =
    reason && typeof reason === "string" && reason.trim()
      ? reason.trim().slice(0, 300)
      : "Submitted UPI reference could not be matched on the campus library bank account.";

  const txn = await Transaction.findOneAndUpdate(
    {
      transactionRef: transactionRef.trim(),
      status: "pending",
      isVerified: false,
    },
    {
      $set: {
        status: "rejected",
        isVerified: false,
        rejectionReason,
        verifiedBy: req.user._id,
      },
    },
    { new: true }
  ).populate("book user");

  if (!txn) {
    const existing = await Transaction.findOne({ transactionRef: transactionRef.trim() });
    if (!existing) {
      res.status(404);
      throw new Error("Transaction record not found");
    }
    res.status(400);
    throw new Error(`Cannot reject transaction in '${existing.status}' status`);
  }

  await writePaymentAudit({
    actor: req.user._id,
    target: txn.user ? txn.user._id : null,
    action: "PAYMENT_REJECTED",
    changes: {
      transactionRef: txn.transactionRef,
      amount: txn.amount,
      reason: rejectionReason,
    },
    ip: req.ip,
  });

  if (txn.user) {
    try {
      await emailEventService.onPaymentFailed(txn, txn.user, txn.book || {}, rejectionReason);
    } catch (e) {
      console.warn("Payment failed notification note:", e.message);
    }
  }

  res.json({
    success: true,
    message: "Payment rejected. Student notification dispatched.",
    data: txn,
  });
});

/**
 * @desc   Process a deposit/payment refund (Librarian / Admin only, atomic single refund)
 * @route  POST /api/payments/refund
 * @access Private (Librarian / Admin)
 */
const processRefund = asyncHandler(async (req, res) => {
  if (!isStaff(req.user)) {
    res.status(403);
    throw new Error("Not authorized to issue refunds");
  }

  const { transactionRef, rentalId, amount, note } = req.body || {};
  const refundAmt = Number(amount);

  if (!Number.isFinite(refundAmt) || refundAmt <= 0) {
    res.status(400);
    throw new Error("A positive refund amount is required");
  }

  const cleanRef = typeof transactionRef === "string" ? transactionRef.trim() : "";
  if (!cleanRef && (!rentalId || !mongoose.Types.ObjectId.isValid(rentalId))) {
    res.status(400);
    throw new Error("A valid transactionRef or rentalId is required for refund");
  }

  const matchTarget = cleanRef ? { transactionRef: cleanRef } : { rental: rentalId };

  // Atomic check-and-transition: transaction must be verified & successful, and
  // refundAmt must be <= (amount - refundedAmount). Marks status='refunded' atomically
  // so any concurrent or second refund attempt fails.
  const sourceTxn = await Transaction.findOneAndUpdate(
    {
      ...matchTarget,
      status: "successful",
      isVerified: true,
      $expr: {
        $gte: [{ $subtract: ["$amount", { $ifNull: ["$refundedAmount", 0] }] }, refundAmt],
      },
    },
    {
      $set: { status: "refunded" },
      $inc: { refundedAmount: refundAmt },
    },
    { new: true }
  ).populate("user book");

  if (!sourceTxn) {
    const existing = await Transaction.findOne({ ...matchTarget }).sort({ createdAt: -1 });
    if (!existing) {
      res.status(404);
      throw new Error("Verified transaction not found for refund");
    }
    if (existing.status === "refunded") {
      res.status(400);
      throw new Error("This transaction has already been refunded");
    }
    if (existing.status !== "successful" || !existing.isVerified) {
      res.status(400);
      throw new Error("Only verified successful transactions can be refunded");
    }
    res.status(400);
    throw new Error("Refund amount exceeds remaining refundable balance");
  }

  const refundRef =
    "RFD-" + Date.now().toString(16).toUpperCase() + "-" + Math.floor(1000 + Math.random() * 9000);

  const refundTxn = await Transaction.create({
    transactionRef: refundRef,
    user: sourceTxn.user ? sourceTxn.user._id : sourceTxn.user,
    rental: sourceTxn.rental || null,
    book: sourceTxn.book ? sourceTxn.book._id : null,
    type: "deposit_refund",
    amount: refundAmt,
    refundedAmount: 0,
    currency: "INR",
    status: "refunded",
    paymentMethod: "campus_deposit_release",
    isVerified: true,
    verifiedAt: new Date(),
    verifiedBy: req.user._id,
    note: note ? String(note).slice(0, 200) : `Refund for ${sourceTxn.transactionRef}`,
  });

  await writePaymentAudit({
    actor: req.user._id,
    target: sourceTxn.user ? sourceTxn.user._id : sourceTxn.user,
    action: "PAYMENT_REFUNDED",
    changes: {
      sourceTransactionRef: sourceTxn.transactionRef,
      refundRef: refundTxn.transactionRef,
      refundAmount: refundAmt,
      originalAmount: sourceTxn.amount,
    },
    ip: req.ip,
  });

  if (sourceTxn.user) {
    emailEventService
      .onRefundCompleted(refundTxn, sourceTxn.user, sourceTxn.book || {})
      .catch((e) => console.warn("Refund completed notification note:", e.message));
  }

  res.json({
    success: true,
    message: "Refund processed and confirmation notification dispatched",
    data: refundTxn,
  });
});

/**
 * @desc   Get user's transactions (students see only their own; staff see all)
 * @route  GET /api/payments
 * @access Private
 */
const getTransactions = asyncHandler(async (req, res) => {
  let filter = { user: req.user._id };
  if (isStaff(req.user)) {
    filter = {};
    if (req.query.status) {
      filter.status = String(req.query.status);
    }
    if (req.query.type) {
      filter.type = String(req.query.type);
    }
  }

  const txns = await Transaction.find(filter)
    .sort({ createdAt: -1 })
    .populate("book", "title author coverUrl")
    .populate("user", "name email usn")
    .populate("rental")
    .populate("verifiedBy", "name email");

  res.json({ success: true, count: txns.length, data: txns });
});

module.exports = {
  initiatePayment,
  submitUtr,
  verifyPayment,
  rejectPayment,
  processRefund,
  getTransactions,
};
