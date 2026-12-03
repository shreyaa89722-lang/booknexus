const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const Book = require("../models/book");
const Rental = require("../models/rental");

const UPDATABLE_BOOK_FIELDS = [
    "title",
    "author",
    "genre",
    "subject",
    "description",
    "coverUrl",
    "condition",
    "rentalPricePerWeek",
];

const ACTIVE_RENTAL_STATUSES = [
    "requested",
    "pending",
    "approved",
    "active",
    "received",
    "overdue",
];

function canModifyBook(book, user) {
    if (!book || !user) return false;
    if (user.role === "admin") return true;
    if (book.listingType === "p2p") {
        return Boolean(book.owner && String(book.owner) === String(user._id));
    }
    return user.role === "librarian";
}

// @desc   Create a library book (librarian / admin only; frontend does not create P2P listings via API)
// @route  POST /api/books
const createBook = asyncHandler(async (req, res) => {
    if (req.user.role !== "librarian" && req.user.role !== "admin") {
        res.status(403);
        throw new Error("Only librarians or administrators can create library books");
    }

    const { title, author, genre, subject, description, coverUrl, condition } = req.body || {};

    if (!title || !author || !genre || !subject) {
        res.status(400);
        throw new Error("title, author, genre and subject are required");
    }

    const book = await Book.create({
        title: String(title).trim(),
        author: String(author).trim(),
        genre: String(genre).trim(),
        subject: String(subject).trim(),
        description: description !== undefined ? String(description) : "",
        coverUrl: coverUrl !== undefined ? String(coverUrl) : "",
        condition: condition || "good",
        listingType: "library",
        owner: null,
        availability: "available",
        rentalPricePerWeek: 0,
    });

    res.status(201).json({ success: true, data: book });
});

// @desc   Get all books (supports search + filters)
// @route  GET /api/books
const getBooks = asyncHandler(async (req, res) => {
    const { q, genre, listingType, availability, page = 1, limit = 20 } = req.query;

    const filter = {};
    if (genre) filter.genre = genre;
    if (listingType) filter.listingType = listingType;
    if (availability) filter.availability = availability;
    if (q) filter.$text = { $search: q };

    const skip = (Number(page) - 1) * Number(limit);

    const [books, total] = await Promise.all([
        Book.find(filter).populate("owner", "name email").skip(skip).limit(Number(limit)).sort({ createdAt: -1 }),
        Book.countDocuments(filter),
    ]);

    res.json({
        success: true,
        data: books,
        pagination: { total, page: Number(page), pages: Math.ceil(total / Number(limit)) },
    });
});

// @desc   Get a single book by id
// @route  GET /api/books/:id
const getBookById = asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        res.status(400);
        throw new Error("Invalid book ID");
    }
    const book = await Book.findById(req.params.id).populate("owner", "name email");
    if (!book) {
        res.status(404);
        throw new Error("Book not found");
    }
    res.json({ success: true, data: book });
});

// @desc   Update a book (allowlisted fields only; owner/listingType/availability never from body)
// @route  PUT /api/books/:id
const updateBook = asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        res.status(400);
        throw new Error("Invalid book ID");
    }
    const book = await Book.findById(req.params.id);
    if (!book) {
        res.status(404);
        throw new Error("Book not found");
    }

    if (!canModifyBook(book, req.user)) {
        res.status(403);
        throw new Error("Not authorized to update this book");
    }

    const body = req.body || {};
    for (const field of UPDATABLE_BOOK_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(body, field) && body[field] !== undefined) {
            if (field === "rentalPricePerWeek") {
                const price = Number(body[field]);
                if (!Number.isFinite(price) || price < 0) {
                    res.status(400);
                    throw new Error("rentalPricePerWeek must be a non-negative number");
                }
                book[field] = price;
            } else if (field === "condition") {
                if (!["new", "good", "fair", "worn"].includes(body[field])) {
                    res.status(400);
                    throw new Error("Invalid book condition");
                }
                book[field] = body[field];
            } else {
                book[field] = String(body[field]).trim();
            }
        }
    }

    await book.save();
    res.json({ success: true, data: book });
});

// @desc   Delete a book (refuses if book has an active rental)
// @route  DELETE /api/books/:id
const deleteBook = asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        res.status(400);
        throw new Error("Invalid book ID");
    }
    const book = await Book.findById(req.params.id);
    if (!book) {
        res.status(404);
        throw new Error("Book not found");
    }

    if (!canModifyBook(book, req.user)) {
        res.status(403);
        throw new Error("Not authorized to delete this book");
    }

    const activeRental = await Rental.exists({
        book: book._id,
        status: { $in: ACTIVE_RENTAL_STATUSES },
    });
    if (activeRental) {
        res.status(400);
        throw new Error("Cannot delete a book that has an active or pending rental");
    }

    await book.deleteOne();
    res.json({ success: true, message: "Book deleted" });
});

module.exports = { createBook, getBooks, getBookById, updateBook, deleteBook };
