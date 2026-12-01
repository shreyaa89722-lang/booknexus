/**
 * Final Authorization, CORS, Rentals, Payments, Books, and Logout Test Suite.
 * Runs against mongodb-memory-server ONLY. Never touches Atlas or sends real emails.
 * Run: node tests/testFinalAuthz.js
 */
process.env.RESEND_API_KEY = "";
process.env.RESEND_TEST_RECIPIENT = "";
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "final-authz-test-secret-at-least-32-chars";
process.env.FINE_PER_DAY = "10";

const path = require("path");
const fs = require("fs");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
require("../backend/config/linuxCaseResolver");

const express = require("express");
const cors = require("cors");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const { createCorsOptions } = require("../backend/config/corsOptions");
const { notFound, errorHandler } = require("../backend/middleware/errorMiddleware");
const generateToken = require("../backend/utils/generateToken");

const User = require("../backend/models/user");
const Book = require("../backend/models/book");
const Rental = require("../backend/models/rental");
const Transaction = require("../backend/models/transaction");
const AuditLog = require("../backend/models/AuditLog");

const authRoutes = require("../backend/routes/authroutes");
const bookRoutes = require("../backend/routes/bookroutes");
const rentalRoutes = require("../backend/routes/rentalroutes");
const paymentRoutes = require("../backend/routes/paymentRoutes");

// Stub email dispatch so background workers never attempt external network calls
const emailService = require("../backend/services/emailService");
emailService.sendRawEmail = async () => ({ success: true, simulated: true });
const emailEventService = require("../backend/services/emailEventService");
emailEventService.onUserLogout = async () => {};

function reqJson(baseUrl, method, urlPath, { token, body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const u = new URL(urlPath, baseUrl);
        const payload = body !== undefined ? JSON.stringify(body) : null;
        const reqHeaders = { ...headers };
        if (payload !== null) {
            reqHeaders["Content-Type"] = "application/json";
            reqHeaders["Content-Length"] = Buffer.byteLength(payload);
        }
        if (token) {
            reqHeaders["Authorization"] = `Bearer ${token}`;
        }
        const req = http.request(
            {
                hostname: u.hostname,
                port: u.port,
                path: u.pathname + u.search,
                method,
                headers: reqHeaders,
            },
            (res) => {
                let raw = "";
                res.on("data", (chunk) => (raw += chunk));
                res.on("end", () => {
                    let json = null;
                    try {
                        json = raw ? JSON.parse(raw) : null;
                    } catch (e) {}
                    resolve({ status: res.statusCode, headers: res.headers, json, raw });
                });
            }
        );
        req.on("error", reject);
        if (payload !== null) req.write(payload);
        req.end();
    });
}

async function runTests() {
    console.log("\n====================================================");
    console.log("FINAL AUTHZ TEST SUITE: CORS, Rentals, Payments, Books, Logout");
    console.log("====================================================\n");

    let passed = 0;
    let failed = 0;

    function assert(cond, msg) {
        if (cond) {
            console.log(`  ✓ ${msg}`);
            passed++;
        } else {
            console.error(`  ✗ FAIL: ${msg}`);
            failed++;
        }
    }

    let mongod;
    let apiServer;
    let corsProdServer;
    let corsDevServer;

    try {
        // --- 1. Static authorize() role check across all backend routes ---
        const VALID_ROLES = new Set(["student", "librarian", "admin"]);
        const routesDir = path.resolve(__dirname, "../backend/routes");
        const routeFiles = fs.readdirSync(routesDir).filter((f) => f.endsWith(".js"));
        const invalidRolesFound = [];
        for (const file of routeFiles) {
            const content = fs.readFileSync(path.join(routesDir, file), "utf8");
            const re = /authorize\(([^)]+)\)/g;
            let m;
            while ((m = re.exec(content))) {
                const args = m[1].match(/["']([^"']+)["']/g) || [];
                for (const rawArg of args) {
                    const roleName = rawArg.slice(1, -1);
                    if (!VALID_ROLES.has(roleName)) {
                        invalidRolesFound.push(`${file}: ${roleName}`);
                    }
                }
            }
        }
        assert(
            invalidRolesFound.length === 0,
            `All route authorize() calls only allow student/librarian/admin (found invalid: ${invalidRolesFound.join(", ") || "none"})`
        );

        // --- 2. CORS Tests (Production & Development modes) ---
        const prodCorsApp = express();
        prodCorsApp.use(
            cors(
                createCorsOptions({
                    NODE_ENV: "production",
                    CLIENT_URL: "https://booknexus.example.edu/, https://portal.example.edu",
                })
            )
        );
        prodCorsApp.get("/api/books", (req, res) => res.json({ ok: true }));
        prodCorsApp.post("/api/auth/student/login", (req, res) => res.json({ ok: true }));
        corsProdServer = await new Promise((r) => {
            const s = prodCorsApp.listen(0, "127.0.0.1", () => r(s));
        });
        const prodUrl = `http://127.0.0.1:${corsProdServer.address().port}`;

        const evilGet = await reqJson(prodUrl, "GET", "/api/books", {
            headers: { Origin: "https://evil.example" },
        });
        assert(
            !evilGet.headers["access-control-allow-origin"],
            "CORS prod: https://evil.example gets NO Access-Control-Allow-Origin on GET"
        );

        const evilPreflight = await reqJson(prodUrl, "OPTIONS", "/api/auth/student/login", {
            headers: {
                Origin: "https://evil.example",
                "Access-Control-Request-Method": "POST",
            },
        });
        assert(
            !evilPreflight.headers["access-control-allow-origin"],
            "CORS prod: https://evil.example gets NO Access-Control-Allow-Origin on OPTIONS preflight"
        );

        const localInProd = await reqJson(prodUrl, "GET", "/api/books", {
            headers: { Origin: "http://localhost:5000" },
        });
        assert(
            !localInProd.headers["access-control-allow-origin"],
            "CORS prod: http://localhost:5000 is NOT allowed when NODE_ENV=production"
        );

        const allowedGet = await reqJson(prodUrl, "GET", "/api/books", {
            headers: { Origin: "https://booknexus.example.edu" },
        });
        assert(
            allowedGet.headers["access-control-allow-origin"] === "https://booknexus.example.edu",
            "CORS prod: exact match origin (after stripping trailing slash) gets Access-Control-Allow-Origin"
        );
        assert(
            allowedGet.headers["access-control-allow-credentials"] !== "true",
            "CORS prod: credentials: false (no Access-Control-Allow-Credentials: true)"
        );

        const devCorsApp = express();
        devCorsApp.use(cors(createCorsOptions({ NODE_ENV: "development", CLIENT_URL: "" })));
        devCorsApp.get("/api/books", (req, res) => res.json({ ok: true }));
        corsDevServer = await new Promise((r) => {
            const s = devCorsApp.listen(0, "127.0.0.1", () => r(s));
        });
        const devUrl = `http://127.0.0.1:${corsDevServer.address().port}`;
        const devAllowed = await reqJson(devUrl, "GET", "/api/books", {
            headers: { Origin: "http://localhost:5000" },
        });
        assert(
            devAllowed.headers["access-control-allow-origin"] === "http://localhost:5000",
            "CORS dev: http://localhost:5000 is allowed in non-production"
        );

        // --- 3. Boot In-Memory MongoDB & API Server ---
        mongod = await MongoMemoryServer.create();
        await mongoose.connect(mongod.getUri());

        const app = express();
        app.use(express.json());
        app.use("/api/auth", authRoutes);
        app.use("/api/books", bookRoutes);
        app.use("/api/rentals", rentalRoutes);
        app.use("/api/payments", paymentRoutes);
        app.use(notFound);
        app.use(errorHandler);

        apiServer = await new Promise((r) => {
            const s = app.listen(0, "127.0.0.1", () => r(s));
        });
        const baseUrl = `http://127.0.0.1:${apiServer.address().port}`;

        // Seed users
        const [studentA, studentB, p2pOwnerA, p2pOwnerB, librarian, admin] = await User.create([
            {
                name: "Student A",
                email: "stud.a@univ.edu",
                usn: "4MC23CS001",
                password: "Password#123",
                role: "student",
                registrationCompleted: true,
                accountStatus: "active",
            },
            {
                name: "Student B",
                email: "stud.b@univ.edu",
                usn: "4MC23CS002",
                password: "Password#123",
                role: "student",
                registrationCompleted: true,
                accountStatus: "active",
            },
            {
                name: "P2P Owner A",
                email: "owner.a@univ.edu",
                usn: "4MC23CS003",
                password: "Password#123",
                role: "student",
                registrationCompleted: true,
                accountStatus: "active",
            },
            {
                name: "P2P Owner B",
                email: "owner.b@univ.edu",
                usn: "4MC23CS004",
                password: "Password#123",
                role: "student",
                registrationCompleted: true,
                accountStatus: "active",
            },
            {
                name: "Librarian",
                email: "lib@univ.edu",
                librarianId: "LIB-100",
                password: "Password#123",
                role: "librarian",
                registrationCompleted: true,
                accountStatus: "active",
            },
            {
                name: "Admin",
                email: "adm@univ.edu",
                adminId: "ADM-100",
                password: "Password#123",
                role: "admin",
                registrationCompleted: true,
                accountStatus: "active",
            },
        ]);

        const tokA = generateToken(studentA);
        const tokB = generateToken(studentB);
        const tokOwnerA = generateToken(p2pOwnerA);
        const tokOwnerB = generateToken(p2pOwnerB);
        const tokLib = generateToken(librarian);
        const tokAdm = generateToken(admin);

        // --- 4. BOOKS AUTHORIZATION ---
        const studentCreateBook = await reqJson(baseUrl, "POST", "/api/books", {
            token: tokA,
            body: { title: "Hack", author: "X", genre: "CS", subject: "CS" },
        });
        assert(studentCreateBook.status === 403, "Books: student cannot create a book (403)");

        const libCreateBook = await reqJson(baseUrl, "POST", "/api/books", {
            token: tokLib,
            body: {
                title: "Clean Architecture",
                author: "Robert Martin",
                genre: "Computer Science",
                subject: "Software",
                listingType: "p2p",
                owner: String(studentA._id),
                rentalPricePerWeek: 999,
            },
        });
        assert(libCreateBook.status === 201, "Books: librarian can create library book (201)");
        assert(
            libCreateBook.json.data.listingType === "library" &&
                libCreateBook.json.data.owner === null &&
                libCreateBook.json.data.rentalPricePerWeek === 0,
            "Books: createBook forces listingType='library', owner=null, price=0 regardless of body"
        );
        const libraryBookId = libCreateBook.json.data._id;

        const studUpdateLibBook = await reqJson(baseUrl, "PUT", `/api/books/${libraryBookId}`, {
            token: tokA,
            body: { title: "Hijacked", owner: String(studentA._id), availability: "unavailable" },
        });
        assert(studUpdateLibBook.status === 403, "Books: student cannot update a library book (403)");

        const studDelLibBook = await reqJson(baseUrl, "DELETE", `/api/books/${libraryBookId}`, {
            token: tokA,
        });
        assert(studDelLibBook.status === 403, "Books: student cannot delete a library book (403)");

        const libUpdateBook = await reqJson(baseUrl, "PUT", `/api/books/${libraryBookId}`, {
            token: tokLib,
            body: {
                title: "Clean Architecture 2nd Ed",
                owner: String(studentA._id),
                listingType: "p2p",
                availability: "rented",
            },
        });
        assert(
            libUpdateBook.status === 200 &&
                libUpdateBook.json.data.title === "Clean Architecture 2nd Ed" &&
                libUpdateBook.json.data.owner === null &&
                libUpdateBook.json.data.listingType === "library" &&
                libUpdateBook.json.data.availability === "available",
            "Books: updateBook ignores owner, listingType, availability from body"
        );

        // Create P2P books directly for P2P ownership tests
        const [p2pBookA, p2pBookB] = await Book.create([
            {
                title: "Algorithms P2P",
                author: "CLRS",
                genre: "CS",
                subject: "Algorithms",
                listingType: "p2p",
                owner: p2pOwnerA._id,
                rentalPricePerWeek: 50,
                availability: "available",
            },
            {
                title: "Compilers P2P",
                author: "Aho",
                genre: "CS",
                subject: "Compilers",
                listingType: "p2p",
                owner: p2pOwnerB._id,
                rentalPricePerWeek: 60,
                availability: "available",
            },
        ]);

        const ownerBUpdateA = await reqJson(baseUrl, "PUT", `/api/books/${p2pBookA._id}`, {
            token: tokOwnerB,
            body: { title: "Tampered" },
        });
        assert(ownerBUpdateA.status === 403, "Books: P2P owner B cannot update P2P owner A's book (403)");

        const ownerAUpdateA = await reqJson(baseUrl, "PUT", `/api/books/${p2pBookA._id}`, {
            token: tokOwnerA,
            body: { title: "Algorithms P2P Revised", owner: String(studentB._id), availability: "unavailable" },
        });
        assert(
            ownerAUpdateA.status === 200 &&
                ownerAUpdateA.json.data.title === "Algorithms P2P Revised" &&
                String(ownerAUpdateA.json.data.owner) === String(p2pOwnerA._id) &&
                ownerAUpdateA.json.data.availability === "available",
            "Books: P2P owner A can update own book while owner/availability remain immutable"
        );

        // --- 5. RENTALS AUTHORIZATION & WORKFLOW ---
        const reqOwnP2p = await reqJson(baseUrl, "POST", "/api/rentals", {
            token: tokOwnerA,
            body: { bookId: String(p2pBookA._id) },
        });
        assert(reqOwnP2p.status === 400, "Rentals: P2P owner cannot rent their own book (400)");

        // Request library book as Student A
        const reqLib = await reqJson(baseUrl, "POST", "/api/rentals", {
            token: tokA,
            body: { bookId: String(libraryBookId) },
        });
        assert(
            reqLib.status === 201 && reqLib.json.data.status === "requested",
            "Rentals: active student can request library book (201, status='requested')"
        );
        const libRentalId = reqLib.json.data._id;

        // Delete book with active rental fails
        const delActiveBook = await reqJson(baseUrl, "DELETE", `/api/books/${libraryBookId}`, {
            token: tokAdm,
        });
        assert(delActiveBook.status === 400, "Books: cannot delete a book with an active/pending rental (400)");

        // Student A cannot approve own rental; Student B cannot approve Student A's rental
        const selfApprove = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/approve`, {
            token: tokA,
        });
        assert(selfApprove.status === 403, "Rentals: renter cannot approve their own rental (403)");

        const otherApprove = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/approve`, {
            token: tokB,
        });
        assert(otherApprove.status === 403, "Rentals: unrelated student cannot approve another student's rental (403)");

        const otherGet = await reqJson(baseUrl, "GET", `/api/rentals/${libRentalId}`, {
            token: tokB,
        });
        assert(otherGet.status === 403, "Rentals: GET /api/rentals/:id blocks unrelated student (403)");

        // Race double-approve by librarian & admin: exactly one 200, one 400
        const [app1, app2] = await Promise.all([
            reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/approve`, { token: tokLib }),
            reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/approve`, { token: tokAdm }),
        ]);
        const appStatuses = [app1.status, app2.status].sort((x, y) => x - y);
        assert(
            appStatuses[0] === 200 && appStatuses[1] === 400,
            `Rentals: concurrent double-approve produces exactly one 200 and one 400 (got ${appStatuses.join(", ")})`
        );

        // Receive without OTP -> 400
        const receiveNoOtp = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/receive`, {
            token: tokLib,
            body: {},
        });
        assert(receiveNoOtp.status === 400, "Rentals: receive without OTP returns 400");

        // Student B cannot call receive -> 403
        const studReceive = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/receive`, {
            token: tokB,
            body: { otp: "000000" },
        });
        assert(studReceive.status === 403, "Rentals: student cannot receive/handover another student's rental (403)");

        // 5 wrong OTPs lock the rental
        const libRentalDoc = await Rental.findById(libRentalId);
        const realOtp = libRentalDoc.pickupOtp;
        const wrongOtp = realOtp === "123456" ? "654321" : "123456";
        let fourthStatus = 0;
        let fifthStatus = 0;
        for (let i = 1; i <= 5; i++) {
            const res = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/receive`, {
                token: tokLib,
                body: { otp: wrongOtp },
            });
            if (i === 4) fourthStatus = res.status;
            if (i === 5) fifthStatus = res.status;
        }
        assert(fourthStatus === 400 && fifthStatus === 429, "Rentals: 5 wrong OTPs lock handover (4th=400, 5th=429)");

        const receiveAfterLock = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/receive`, {
            token: tokLib,
            body: { otp: realOtp },
        });
        assert(receiveAfterLock.status === 429, "Rentals: valid OTP rejected with 429 after 5 wrong attempts lock");

        // Unlock via fresh second rental for receive -> penalty -> payment -> return flow
        await Rental.findByIdAndUpdate(libRentalId, {
            $set: { pickupOtpLocked: false, pickupOtpAttempts: 0 },
        });
        const receiveOk = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/receive`, {
            token: tokLib,
            body: { otp: realOtp },
        });
        assert(
            receiveOk.status === 200 && receiveOk.json.data.status === "received",
            "Rentals: valid OTP transitions approved -> received (200)"
        );

        // P2P owner isolation test
        const reqP2pA = await reqJson(baseUrl, "POST", "/api/rentals", {
            token: tokA,
            body: { bookId: String(p2pBookA._id) },
        });
        const p2pRentalId = reqP2pA.json.data._id;
        const ownerBApproveA = await reqJson(baseUrl, "PUT", `/api/rentals/${p2pRentalId}/approve`, {
            token: tokOwnerB,
        });
        assert(ownerBApproveA.status === 403, "Rentals: P2P owner B cannot approve P2P owner A's book rental (403)");
        const ownerAApproveA = await reqJson(baseUrl, "PUT", `/api/rentals/${p2pRentalId}/approve`, {
            token: tokOwnerA,
        });
        assert(ownerAApproveA.status === 200, "Rentals: P2P owner A can approve rental of their own book (200)");
        const ownerAPenalty = await reqJson(baseUrl, "POST", `/api/rentals/${p2pRentalId}/penalty`, {
            token: tokOwnerA,
        });
        assert(ownerAPenalty.status === 403, "Rentals: P2P owner cannot assess penalty (staff only, 403)");

        // Student cannot penalize or mark returned
        const studPenalty = await reqJson(baseUrl, "POST", `/api/rentals/${libRentalId}/penalty`, {
            token: tokB,
            body: { daysOverdue: 100, finePerDay: 500 },
        });
        assert(studPenalty.status === 403, "Rentals: student cannot penalise another student's rental (403)");

        const studReturn = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/return`, {
            token: tokA,
        });
        assert(studReturn.status === 403, "Rentals: renter cannot self-mark rental returned (403)");

        // Set dueDate 3 days in the past (server FINE_PER_DAY = 10 -> 30)
        await Rental.findByIdAndUpdate(libRentalId, {
            $set: { dueDate: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) },
        });
        const libPenalty1 = await reqJson(baseUrl, "POST", `/api/rentals/${libRentalId}/penalty`, {
            token: tokLib,
            body: { daysOverdue: 999, finePerDay: 9999 },
        });
        assert(
            libPenalty1.status === 200 && libPenalty1.json.data.penaltyAmount === 30,
            `Rentals: server ignores body daysOverdue/finePerDay and computes 30 (got ${libPenalty1.json?.data?.penaltyAmount})`
        );

        const libPenalty2 = await reqJson(baseUrl, "POST", `/api/rentals/${libRentalId}/penalty`, {
            token: tokLib,
            body: { daysOverdue: 50, finePerDay: 500 },
        });
        assert(
            libPenalty2.status === 200 && libPenalty2.json.data.penaltyAmount === 30,
            "Rentals: calling penalty twice recomputes (stays 30) instead of accumulating"
        );

        // --- 6. PAYMENTS AUTHORIZATION & ATOMICITY ---
        // Initiate as Student B on Student A's rental -> 403
        const otherInit = await reqJson(baseUrl, "POST", "/api/payments/initiate", {
            token: tokB,
            body: { rentalId: libRentalId, amount: 1 },
        });
        assert(otherInit.status === 403, "Payments: student B cannot initiate payment for student A's rental (403)");

        // Initiate as Student A sending spoofed amount=1 -> server computes 30
        const initOk = await reqJson(baseUrl, "POST", "/api/payments/initiate", {
            token: tokA,
            body: { rentalId: libRentalId, type: "fine_payment", amount: 1 },
        });
        assert(
            initOk.status === 201 && initOk.json.data.amount === 30,
            `Payments: initiate ignores req.body.amount=1 and computes server amount=30 (got ${initOk.json?.data?.amount})`
        );
        const txnRefFull = initOk.json.data.transactionRef;

        // Submit UTR by wrong user -> 403; invalid format -> 400; valid -> 200
        const otherUtr = await reqJson(baseUrl, "POST", "/api/payments/submit-utr", {
            token: tokB,
            body: { transactionRef: txnRefFull, utrNumber: "UTR123456789" },
        });
        assert(otherUtr.status === 403, "Payments: another student cannot submit UTR (403)");

        const badUtr = await reqJson(baseUrl, "POST", "/api/payments/submit-utr", {
            token: tokA,
            body: { transactionRef: txnRefFull, utrNumber: "bad" },
        });
        assert(badUtr.status === 400, "Payments: invalid UTR format rejected (400)");

        const okUtr = await reqJson(baseUrl, "POST", "/api/payments/submit-utr", {
            token: tokA,
            body: { transactionRef: txnRefFull, utrNumber: "UTR9876543210" },
        });
        assert(okUtr.status === 200 && okUtr.json.data.status === "pending", "Payments: valid UTR transitions to pending");

        // Student cannot verify, reject, or refund -> 403
        const studVerify = await reqJson(baseUrl, "POST", "/api/payments/verify", {
            token: tokA,
            body: { transactionRef: txnRefFull, serverVerificationCode: "bypass123" },
        });
        assert(studVerify.status === 403, "Payments: student cannot verify payment even with verificationCode (403)");

        const studReject = await reqJson(baseUrl, "POST", "/api/payments/reject", {
            token: tokA,
            body: { transactionRef: txnRefFull },
        });
        assert(studReject.status === 403, "Payments: student cannot reject payment (403)");

        const studRefund = await reqJson(baseUrl, "POST", "/api/payments/refund", {
            token: tokA,
            body: { transactionRef: txnRefFull, amount: 10 },
        });
        assert(studRefund.status === 403, "Payments: student cannot refund payment (403)");

        // Partial payment verification test: create a ₹20 pending transaction against a ₹30 rental penalty
        const partialTxn = await Transaction.create({
            transactionRef: "TXN-PARTIAL-20",
            user: studentA._id,
            rental: libRentalId,
            book: libraryBookId,
            type: "fine_payment",
            amount: 20,
            status: "pending",
            isVerified: false,
            gatewayReference: "UTRPARTIAL20",
        });
        const verifyPartial = await reqJson(baseUrl, "POST", "/api/payments/verify", {
            token: tokLib,
            body: { transactionRef: partialTxn.transactionRef },
        });
        assert(verifyPartial.status === 200, "Payments: librarian can verify pending payment (200)");
        const rentalAfterPartial = await Rental.findById(libRentalId);
        assert(
            rentalAfterPartial.penaltyAmount === 10,
            `Payments: partial ₹20 verification on ₹30 penalty leaves ₹10 (got ${rentalAfterPartial.penaltyAmount})`
        );

        // UTR resubmission after verification fails -> 400
        const postVerifyUtr = await reqJson(baseUrl, "POST", "/api/payments/submit-utr", {
            token: tokA,
            body: { transactionRef: partialTxn.transactionRef, utrNumber: "UTRNEW123456" },
        });
        assert(postVerifyUtr.status === 400, "Payments: cannot submit UTR after transaction is verified (400)");

        // Over-refund fails -> 400
        const overRefund = await reqJson(baseUrl, "POST", "/api/payments/refund", {
            token: tokLib,
            body: { transactionRef: partialTxn.transactionRef, amount: 25 },
        });
        assert(overRefund.status === 400, "Payments: over-refund (> verified amount) rejected (400)");

        // Concurrent double-refund: exactly one 200 and one 400
        const [ref1, ref2] = await Promise.all([
            reqJson(baseUrl, "POST", "/api/payments/refund", {
                token: tokLib,
                body: { transactionRef: partialTxn.transactionRef, amount: 20 },
            }),
            reqJson(baseUrl, "POST", "/api/payments/refund", {
                token: tokAdm,
                body: { transactionRef: partialTxn.transactionRef, amount: 20 },
            }),
        ]);
        const refStatuses = [ref1.status, ref2.status].sort((x, y) => x - y);
        assert(
            refStatuses[0] === 200 && refStatuses[1] === 400,
            `Payments: concurrent double-refund yields one 200 and one 400 (got ${refStatuses.join(", ")})`
        );

        // Transaction listing visibility: Student B sees 0, Student A sees own, Staff sees all
        const listB = await reqJson(baseUrl, "GET", "/api/payments", { token: tokB });
        const listA = await reqJson(baseUrl, "GET", "/api/payments", { token: tokA });
        const listLib = await reqJson(baseUrl, "GET", "/api/payments", { token: tokLib });
        assert(
            listB.status === 200 && listB.json.count === 0 && listA.json.count >= 2 && listLib.json.count >= 2,
            "Payments: students see only their own transactions; staff see all"
        );

        // AuditLog check: payment events logged and NO UTRs stored
        const payAudits = await AuditLog.find({ action: { $regex: /^PAYMENT_/ } }).lean();
        const auditText = JSON.stringify(payAudits);
        assert(
            payAudits.length >= 3 && !auditText.includes("UTR9876543210") && !auditText.includes("UTRPARTIAL20"),
            "Payments: AuditLogs written for state changes without storing UTR strings"
        );

        // Return rental by librarian
        const libReturnOk = await reqJson(baseUrl, "PUT", `/api/rentals/${libRentalId}/return`, {
            token: tokLib,
        });
        assert(
            libReturnOk.status === 200 && libReturnOk.json.data.status === "returned",
            "Rentals: librarian marks overdue/received rental returned (200)"
        );

        // Delete book now that rental is returned succeeds
        const delReturnedBook = await reqJson(baseUrl, "DELETE", `/api/books/${libraryBookId}`, {
            token: tokAdm,
        });
        assert(delReturnedBook.status === 200, "Books: delete succeeds after rental is returned (200)");

        // --- 7. LOGOUT TOKEN REVOCATION ---
        const meBefore = await reqJson(baseUrl, "GET", "/api/auth/me", { token: tokA });
        assert(meBefore.status === 200, "Logout: token works on GET /api/auth/me before logout (200)");

        const doLogout = await reqJson(baseUrl, "POST", "/api/auth/logout", { token: tokA });
        assert(doLogout.status === 200, "Logout: POST /api/auth/logout succeeds with valid token (200)");

        const meAfter = await reqJson(baseUrl, "GET", "/api/auth/me", { token: tokA });
        assert(meAfter.status === 401, "Logout: token stops working immediately after logout (401 on /api/auth/me)");
    } finally {
        if (apiServer) await new Promise((r) => apiServer.close(r));
        if (corsProdServer) await new Promise((r) => corsProdServer.close(r));
        if (corsDevServer) await new Promise((r) => corsDevServer.close(r));
        if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
        if (mongod) await mongod.stop();
    }

    console.log("\n====================================================");
    console.log(`Final Authz Results: ${passed} passed, ${failed} failed.`);
    console.log("====================================================\n");
    process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
    console.error("Test execution error:", err);
    process.exit(1);
});
