const asyncHandler = require("express-async-handler");
const crypto = require("crypto");
const mongoose = require("mongoose");
const Rental = require("../models/rental");
const Book = require("../models/book");
const User = require("../models/user");
const { recordRentalOnChain, recordReturnOnChain } = require("../services/blockchainService");
const emailService = require("../services/emailService");
const emailEventService = require("../services/emailEventService");
const { sha256 } = require("../utils/secure");

const DEFAULT_LOAN_DAYS = 14;
const MAX_OTP_ATTEMPTS = 5;

function getFinePerDay() {
    const val = Number(process.env.FINE_PER_DAY);
    return Number.isFinite(val) && val > 0 ? val : 10;
}

function safeOtpEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const ha = Buffer.from(sha256(a), "hex");
    const hb = Buffer.from(sha256(b), "hex");
    return ha.length === hb.length && crypto.timingSafeEqual(ha, hb);
}

/**
 * Policy:
 * - Never the renter
 * - P2P books: only the book's owner
 * - Library books: librarian or admin
 */
function canManageRental(rental, user) {
    if (!rental || !user) return false;
    const userId = String(user._id);
    const renterId = String(rental.renter?._id || rental.renter);
    if (renterId === userId) return false;

    const book = rental.book && typeof rental.book === "object" ? rental.book : null;
    const ownerId = (book && book.owner) ? String(book.owner._id || book.owner) : (rental.owner ? String(rental.owner._id || rental.owner) : null);
    const isP2P = (book && book.listingType === "p2p") || Boolean(ownerId);

    if (isP2P) {
        return Boolean(ownerId && ownerId === userId);
    }
    return user.role === "librarian" || user.role === "admin";
}

function sanitizeRentalForUser(rentalDoc, user) {
    const obj = typeof rentalDoc.toObject === "function" ? rentalDoc.toObject() : { ...rentalDoc };
    const renterId = String(obj.renter?._id || obj.renter || "");
    if (renterId !== String(user._id)) {
        delete obj.pickupOtp;
    }
    return obj;
}

function assertValidRentalId(id, res) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
        res.status(400);
        throw new Error("Invalid rental ID");
    }
}

// @desc   Request to rent or borrow a book (Order creation)
// @route  POST /api/rentals
const requestRental = asyncHandler(async (req, res) => {
    if (
        req.user.role !== "student" ||
        req.user.accountStatus !== "active" ||
        req.user.registrationCompleted !== true
    ) {
        res.status(403);
        throw new Error("Only active students with completed registration can request rentals");
    }

    const { bookId } = req.body;
    const book = await Book.findById(bookId);
    if (!book) {
        res.status(404);
        throw new Error("Book not found");
    }
    if (book.availability !== "available") {
        res.status(400);
        throw new Error("This book is not currently available");
    }
    if (book.owner && book.owner.toString() === req.user._id.toString()) {
        res.status(400);
        throw new Error("You cannot rent your own listed book");
    }

    const pickupOtp = String(crypto.randomInt(100000, 1000000));

    const rental = await Rental.create({
        book: book._id,
        renter: req.user._id,
        owner: book.owner || null,
        pickupOtp,
        pickupOtpAttempts: 0,
        pickupOtpLocked: false,
        status: "requested",
        requestDate: new Date(),
    });

    try {
        emailEventService.onBorrowSubmitted(rental, req.user, book)
            .catch(e => console.warn("Borrow submitted event note:", e.message));
    } catch (e) {}

    try {
        emailService.sendBookBuyingNotification(req.user, book, rental)
            .catch(e => console.warn("Book buying notification warning:", e.message));
    } catch (e) {}

    res.status(201).json({ success: true, data: sanitizeRentalForUser(rental, req.user) });
});

// @desc   Approve / Accept a rental request
// @route  PUT /api/rentals/:id/approve
const approveRental = asyncHandler(async (req, res) => {
    assertValidRentalId(req.params.id, res);
    const existing = await Rental.findById(req.params.id).populate("book");
    if (!existing) {
        res.status(404);
        throw new Error("Rental request not found");
    }

    if (!canManageRental(existing, req.user)) {
        res.status(403);
        throw new Error("Not authorized to approve this rental");
    }
    if (!existing.book || existing.book.availability !== "available") {
        res.status(400);
        throw new Error("This book is not currently available for approval");
    }

    const now = new Date();
    const dueDate = new Date(now.getTime() + DEFAULT_LOAN_DAYS * 24 * 60 * 60 * 1000);
    const pickupOtp = existing.pickupOtp || String(crypto.randomInt(100000, 1000000));

    const rental = await Rental.findOneAndUpdate(
        { _id: req.params.id, status: { $in: ["requested", "pending"] } },
        {
            $set: {
                status: "approved",
                approvedDate: now,
                dueDate,
                pickupOtp,
                pickupOtpAttempts: 0,
                pickupOtpLocked: false,
            },
        },
        { new: true }
    ).populate("book");

    if (!rental) {
        res.status(400);
        throw new Error(`Cannot approve a rental in '${existing.status}' status`);
    }

    await Book.findOneAndUpdate(
        { _id: rental.book._id, availability: "available" },
        { $set: { availability: "rented" } }
    );

    try {
        const dueDateUnix = Math.floor(rental.dueDate.getTime() / 1000);
        const onChainResult = await recordRentalOnChain(rental.book._id.toString(), req.user.walletAddress, dueDateUnix);
        if (onChainResult) {
            const chainPatch = {};
            if (onChainResult.txHash) chainPatch.contractTxHash = onChainResult.txHash;
            if (onChainResult.onChainRentalId !== null && onChainResult.onChainRentalId !== undefined) {
                chainPatch.onChainRentalId = onChainResult.onChainRentalId;
            }
            if (Object.keys(chainPatch).length > 0) {
                await Rental.findByIdAndUpdate(rental._id, { $set: chainPatch });
            }
        }
    } catch (err) {
        console.error("Blockchain recording failed (non-fatal):", err.message);
    }

    try {
        const renterUser = await User.findById(rental.renter);
        if (renterUser) {
            emailEventService.onBorrowApproved(rental, renterUser, rental.book)
                .catch(e => console.warn("Borrow approved event error:", e.message));
            emailService.sendBookAcceptedNotification(renterUser, rental.book, rental)
                .catch(e => console.warn("Accepted notification warning:", e.message));
            emailService.sendOtpNotification(renterUser, rental.pickupOtp, "Counter Pickup Verification", { bookTitle: rental.book.title, expiryMinutes: 15 })
                .catch(e => console.warn("OTP notification warning:", e.message));
        }
    } catch (e) {}

    res.json({ success: true, data: sanitizeRentalForUser(rental, req.user) });
});

// @desc   Confirm book handover / Successfully Received (mandatory timing-safe OTP, max 5 tries)
// @route  PUT /api/rentals/:id/receive
const receiveRental = asyncHandler(async (req, res) => {
    assertValidRentalId(req.params.id, res);
    const otp = req.body && req.body.otp != null ? String(req.body.otp).trim() : "";

    const existing = await Rental.findById(req.params.id).populate("book");
    if (!existing) {
        res.status(404);
        throw new Error("Rental request not found");
    }

    if (!canManageRental(existing, req.user)) {
        res.status(403);
        throw new Error("Not authorized to confirm handover for this rental");
    }

    if (!otp) {
        res.status(400);
        throw new Error("Pickup OTP code is required");
    }

    if (existing.status !== "approved") {
        res.status(400);
        throw new Error(`Cannot confirm handover for rental in '${existing.status}' status`);
    }

    if (existing.pickupOtpLocked || (existing.pickupOtpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
        res.status(429);
        throw new Error("Pickup OTP verification locked after too many failed attempts");
    }

    if (!existing.pickupOtp || !safeOtpEqual(otp, existing.pickupOtp)) {
        const bumped = await Rental.findOneAndUpdate(
            { _id: existing._id, status: "approved", pickupOtpLocked: { $ne: true } },
            { $inc: { pickupOtpAttempts: 1 } },
            { new: true }
        );
        const attempts = bumped ? bumped.pickupOtpAttempts : MAX_OTP_ATTEMPTS;
        if (attempts >= MAX_OTP_ATTEMPTS) {
            await Rental.findOneAndUpdate(
                { _id: existing._id, pickupOtpAttempts: { $gte: MAX_OTP_ATTEMPTS } },
                { $set: { pickupOtpLocked: true } }
            );
            res.status(429);
            throw new Error("Pickup OTP verification locked after too many failed attempts");
        }
        const remaining = MAX_OTP_ATTEMPTS - attempts;
        res.status(400);
        throw new Error(`Invalid pickup OTP code (${remaining} attempt${remaining === 1 ? "" : "s"} remaining)`);
    }

    const rental = await Rental.findOneAndUpdate(
        {
            _id: existing._id,
            status: "approved",
            pickupOtpLocked: { $ne: true },
            pickupOtpAttempts: { $lt: MAX_OTP_ATTEMPTS },
        },
        {
            $set: {
                status: "received",
                receivedDate: new Date(),
            },
        },
        { new: true }
    ).populate("book");

    if (!rental) {
        res.status(400);
        throw new Error("Rental handover already confirmed or locked");
    }

    try {
        const renterUser = await User.findById(rental.renter);
        if (renterUser) {
            emailEventService.onRentalStarted(rental, renterUser, rental.book)
                .catch(e => console.warn("Rental started event error:", e.message));
            emailService.sendSuccessfullyReceivedNotification(renterUser, rental.book, rental)
                .catch(e => console.warn("Successfully received notification warning:", e.message));
        }
    } catch (e) {}

    res.json({
        success: true,
        message: "Handover confirmed and book successfully received!",
        data: sanitizeRentalForUser(rental, req.user),
    });
});

// @desc   Assess late penalty / overdue notice (server-computed from dueDate and FINE_PER_DAY)
// @route  POST /api/rentals/:id/penalty
const penaltyRental = asyncHandler(async (req, res) => {
    assertValidRentalId(req.params.id, res);
    if (req.user.role !== "librarian" && req.user.role !== "admin") {
        res.status(403);
        throw new Error("Only librarians or admins can assess overdue penalties");
    }

    const existing = await Rental.findById(req.params.id).populate("book");
    if (!existing) {
        res.status(404);
        throw new Error("Rental request not found");
    }
    if (String(existing.renter) === String(req.user._id)) {
        res.status(403);
        throw new Error("Cannot assess penalty on your own rental");
    }
    if (!existing.dueDate || Date.now() <= new Date(existing.dueDate).getTime()) {
        res.status(400);
        throw new Error("Rental is not overdue yet");
    }

    const msPerDay = 24 * 60 * 60 * 1000;
    const daysOverdue = Math.max(1, Math.floor((Date.now() - new Date(existing.dueDate).getTime()) / msPerDay));
    const finePerDay = getFinePerDay();
    const totalGrossFine = daysOverdue * finePerDay;
    const alreadyPaid = Number(existing.penaltyPaid || 0);
    const outstandingPenalty = Math.max(0, totalGrossFine - alreadyPaid);

    const rental = await Rental.findOneAndUpdate(
        {
            _id: existing._id,
            status: { $in: ["received", "overdue"] },
            dueDate: { $lt: new Date() },
        },
        {
            $set: {
                status: "overdue",
                penaltyAmount: outstandingPenalty,
            },
        },
        { new: true }
    ).populate("book");

    if (!rental) {
        res.status(400);
        throw new Error(`Cannot assess penalty for rental in '${existing.status}' status`);
    }

    try {
        const renterUser = await User.findById(rental.renter);
        if (renterUser) {
            emailEventService.onOverdueNotice(rental, renterUser, rental.book, {
                daysOverdue,
                finePerDay,
                totalPenalty: outstandingPenalty,
            }).catch(e => console.warn("Overdue notice event error:", e.message));
            emailService.sendPenaltyNotification(renterUser, rental.book, rental, {
                daysOverdue,
                finePerDay,
                totalPenalty: outstandingPenalty,
            }).catch(e => console.warn("Penalty notification warning:", e.message));
        }
    } catch (e) {}

    res.json({
        success: true,
        message: "Overdue penalty assessed and notification dispatched",
        data: sanitizeRentalForUser(rental, req.user),
    });
});

// @desc   Reject a rental request
// @route  PUT /api/rentals/:id/reject
const rejectRental = asyncHandler(async (req, res) => {
    assertValidRentalId(req.params.id, res);
    const existing = await Rental.findById(req.params.id).populate("book");
    if (!existing) {
        res.status(404);
        throw new Error("Rental request not found");
    }

    if (!canManageRental(existing, req.user)) {
        res.status(403);
        throw new Error("Not authorized to reject this rental");
    }

    const rental = await Rental.findOneAndUpdate(
        { _id: req.params.id, status: { $in: ["requested", "pending"] } },
        { $set: { status: "rejected" } },
        { new: true }
    ).populate("book");

    if (!rental) {
        res.status(400);
        throw new Error(`Cannot reject a rental in '${existing.status}' status`);
    }

    try {
        const renterUser = await User.findById(rental.renter);
        if (renterUser) {
            emailEventService.onBorrowRejected(rental, renterUser, rental.book, req.body && req.body.reason)
                .catch(e => console.warn("Borrow rejected event error:", e.message));
        }
    } catch (e) {}

    res.json({ success: true, data: sanitizeRentalForUser(rental, req.user) });
});

// @desc   Mark a rental as returned
// @route  PUT /api/rentals/:id/return
const returnRental = asyncHandler(async (req, res) => {
    assertValidRentalId(req.params.id, res);
    const existing = await Rental.findById(req.params.id).populate("book");
    if (!existing) {
        res.status(404);
        throw new Error("Rental request not found");
    }

    if (!canManageRental(existing, req.user)) {
        res.status(403);
        throw new Error("Not authorized to return this rental");
    }

    const rental = await Rental.findOneAndUpdate(
        { _id: req.params.id, status: { $in: ["received", "active", "overdue"] } },
        {
            $set: {
                status: "returned",
                returnDate: new Date(),
            },
        },
        { new: true }
    ).populate("book");

    if (!rental) {
        res.status(400);
        throw new Error(`Cannot mark rental in '${existing.status}' status as returned`);
    }

    try {
        if (rental.onChainRentalId !== null && rental.onChainRentalId !== undefined) {
            const retTx = await recordReturnOnChain(rental.onChainRentalId);
            if (retTx) {
                await Rental.findByIdAndUpdate(rental._id, { $set: { returnTxHash: retTx } });
                rental.returnTxHash = retTx;
            }
        }
    } catch (err) {
        console.error("Blockchain return recording failed (non-fatal):", err.message);
    }

    const bookId = rental.book && rental.book._id ? rental.book._id : rental.book;
    await Book.findByIdAndUpdate(bookId, { availability: "available" });

    try {
        const renterUser = await User.findById(rental.renter);
        if (renterUser) {
            emailEventService.onReturnConfirmed(rental, renterUser, rental.book)
                .catch(e => console.warn("Return confirmed event error:", e.message));
            emailEventService.onRentalCompleted(rental, renterUser, rental.book, {
                txHash: rental.returnTxHash,
            }).catch(e => console.warn("Rental completed event error:", e.message));
            emailService.sendOverallCompletedNotification(renterUser, rental.book, rental)
                .catch(e => console.warn("Overall completed notification warning:", e.message));
        }
    } catch (e) {}

    res.json({
        success: true,
        message: "Rental returned and cycle completed!",
        data: sanitizeRentalForUser(rental, req.user),
    });
});

// @desc   Get rentals (scoped to the logged-in user's role)
// @route  GET /api/rentals
const getRentals = asyncHandler(async (req, res) => {
    let filter = {};
    if (req.user && (req.user.role === "admin" || req.user.role === "librarian")) {
        filter = {};
    } else if (req.user) {
        filter = { $or: [{ renter: req.user._id }, { owner: req.user._id }] };
    } else {
        return res.status(401).json({ success: false, message: "Not authorized" });
    }

    const rentals = await Rental.find(filter)
        .populate("book", "title author coverUrl genre subject listingType rentalPricePerWeek availability owner")
        .populate("renter", "name email")
        .populate("owner", "name email")
        .sort({ createdAt: -1 });

    res.json({ success: true, data: rentals.map((r) => sanitizeRentalForUser(r, req.user)) });
});

// @desc   Get single rental by id (renter, P2P owner, or staff)
// @route  GET /api/rentals/:id
const getRentalById = asyncHandler(async (req, res) => {
    assertValidRentalId(req.params.id, res);
    const rental = await Rental.findById(req.params.id)
        .populate("book", "title author coverUrl genre subject listingType rentalPricePerWeek availability owner")
        .populate("renter", "name email")
        .populate("owner", "name email");

    if (!rental) {
        res.status(404);
        throw new Error("Rental request not found");
    }

    const userId = String(req.user._id);
    const isStaff = req.user.role === "admin" || req.user.role === "librarian";
    const isRenter = String(rental.renter?._id || rental.renter) === userId;
    const ownerId = rental.owner ? String(rental.owner?._id || rental.owner) : (rental.book && rental.book.owner ? String(rental.book.owner) : null);
    const isOwner = Boolean(ownerId && ownerId === userId);

    if (!isStaff && !isRenter && !isOwner) {
        res.status(403);
        throw new Error("Not authorized to view this rental");
    }

    res.json({ success: true, data: sanitizeRentalForUser(rental, req.user) });
});

module.exports = {
    requestRental,
    approveRental,
    receiveRental,
    penaltyRental,
    rejectRental,
    returnRental,
    getRentals,
    getRentalById,
};
