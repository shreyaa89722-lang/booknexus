/**
 * Isolated E2E Server & Mail-Capture Harness.
 * Loads the REAL backend/server.js from a clean git-archive export (zero .env, zero Atlas).
 * Binds Express to 127.0.0.1:5055 and exposes captured emails on http://127.0.0.1:5056/__mail?to=EMAIL.
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const crypto = require("crypto");

const EXPORT_DIR = path.resolve(process.env.E2E_EXPORT_DIR || path.join(os.tmpdir(), "booknexus-e2e"));
const backendDir = path.join(EXPORT_DIR, "backend");
const backendNodeModules = path.join(backendDir, "node_modules");

if (!fs.existsSync(backendDir)) {
  console.error(`FATAL: Clean export not found at ${EXPORT_DIR}. Run node e2e/prepareExport.js first.`);
  process.exit(1);
}
if (fs.existsSync(path.join(backendDir, ".env")) || fs.existsSync(path.join(EXPORT_DIR, ".env"))) {
  console.error("FATAL: .env exists inside clean export directory. Refusing to run.");
  process.exit(1);
}

if (!module.paths.includes(backendNodeModules)) {
  module.paths.push(backendNodeModules);
}

const express = require("express");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

// Force isolated in-memory runtime settings before server.js loads
process.env.NODE_ENV = "development";
process.env.ALLOW_LOCAL_DB = "true";
process.env.PORT = process.env.E2E_PORT || "5055";
process.env.CLIENT_URL = `http://127.0.0.1:${process.env.PORT},http://localhost:${process.env.PORT}`;
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.JWT_EXPIRES_IN = "7d";
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "e2e-synthetic-client-id.apps.googleusercontent.com";
process.env.RESEND_API_KEY = "";
process.env.RESEND_TEST_RECIPIENT = "";
process.env.REGISTER_START_MIN_MS = "100";
process.env.FINE_PER_DAY = "10";

const MAIL_PORT = parseInt(process.env.E2E_MAIL_PORT || "5056", 10);
const capturedMails = [];

function startMailCaptureServer() {
  const mailServer = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1:5056");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/json");
    if (u.pathname === "/__mail") {
      const to = (u.searchParams.get("to") || "").trim().toLowerCase();
      const filtered = to ? capturedMails.filter((m) => m.to === to) : capturedMails;
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, count: filtered.length, messages: filtered }));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ success: false, message: "Not found" }));
  });
  return new Promise((resolve) => {
    mailServer.listen(MAIL_PORT, "127.0.0.1", () => {
      console.log(`Mail capture server listening on http://127.0.0.1:${MAIL_PORT}/__mail`);
      resolve(mailServer);
    });
  });
}

async function seedData() {
  const CollegeStudent = require(path.join(backendDir, "models/collegeStudent"));
  const User = require(path.join(backendDir, "models/user"));
  const Book = require(path.join(backendDir, "models/book"));

  const studentPass = crypto.randomBytes(8).toString("hex") + "A1!";
  const libPass = crypto.randomBytes(8).toString("hex") + "L1!";
  const adminPass = crypto.randomBytes(8).toString("hex") + "Z1!";

  const [r1, r2, r3, rCompleted, rOwner] = await CollegeStudent.create([
    { name: "Rohan Sharma", email: "rohan.e2e@univ.edu", usn: "4MC23CS101", dob: "2004-03-10", branch: "CS", semester: "5", active: true, claimedBy: null, claimedAt: null },
    { name: "Meera Nair", email: "meera.e2e@univ.edu", usn: "4MC23CS102", dob: "2004-07-22", branch: "IS", semester: "5", active: true, claimedBy: null, claimedAt: null },
    { name: "Kabir Patel", email: "kabir.e2e@univ.edu", usn: "4MC23CS103", dob: "2004-11-05", branch: "EC", semester: "5", active: true, claimedBy: null, claimedAt: null },
    { name: "Ananya Rao", email: "ananya.e2e@univ.edu", usn: "4MC23CS104", dob: "2004-01-19", branch: "CS", semester: "5", active: true },
    { name: "Vikram Joshi", email: "vikram.e2e@univ.edu", usn: "4MC23CS105", dob: "2004-09-12", branch: "CS", semester: "5", active: true },
  ]);

  const completedStudent = await User.create({
    name: rCompleted.name,
    email: rCompleted.email,
    usn: rCompleted.usn,
    dob: rCompleted.dob,
    password: studentPass,
    role: "student",
    registrationCompleted: true,
    quizCompleted: true,
    onboardingStep: "completed",
    accountStatus: "active",
  });
  await CollegeStudent.findByIdAndUpdate(rCompleted._id, { claimedBy: completedStudent._id, claimedAt: new Date() });

  const p2pOwner = await User.create({
    name: rOwner.name,
    email: rOwner.email,
    usn: rOwner.usn,
    dob: rOwner.dob,
    password: studentPass,
    role: "student",
    registrationCompleted: true,
    quizCompleted: true,
    onboardingStep: "completed",
    accountStatus: "active",
  });
  await CollegeStudent.findByIdAndUpdate(rOwner._id, { claimedBy: p2pOwner._id, claimedAt: new Date() });

  const librarian = await User.create({
    name: "E2E Librarian",
    email: "librarian.e2e@univ.edu",
    librarianId: "LIB-E2E",
    password: libPass,
    role: "librarian",
    registrationCompleted: true,
    accountStatus: "active",
  });

  const admin = await User.create({
    name: "E2E Admin",
    email: "admin.e2e@univ.edu",
    adminId: "ADM-E2E",
    password: adminPass,
    role: "admin",
    registrationCompleted: true,
    accountStatus: "active",
  });

  const libBook = await Book.create({
    title: "Clean Code",
    author: "Robert C. Martin",
    genre: "Computer Science",
    subject: "Software Engineering",
    listingType: "library",
    owner: null,
    availability: "available",
  });

  const p2pBook = await Book.create({
    title: "Database System Concepts",
    author: "Silberschatz",
    genre: "Computer Science",
    subject: "Databases",
    listingType: "p2p",
    owner: p2pOwner._id,
    rentalPricePerWeek: 45,
    availability: "available",
  });

  console.log("=== E2E SEEDED ACCOUNTS (IN-MEMORY ONLY, CREDENTIALS MASKED) ===");
  console.log(`Roster 1: rohan.e2e@univ.edu / 4MC23CS101 / 2004-03-10 / Rohan Sharma`);
  console.log(`Roster 2: meera.e2e@univ.edu / 4MC23CS102 / 2004-07-22 / Meera Nair`);
  console.log(`Roster 3: kabir.e2e@univ.edu / 4MC23CS103 / 2004-11-05 / Kabir Patel`);
  console.log(`Completed Student: ${completedStudent.email} / ${completedStudent.usn} / pass=***`);
  console.log(`P2P Owner Student: ${p2pOwner.email} / ${p2pOwner.usn} / pass=***`);
  console.log(`Librarian: ${librarian.email} / ID=${librarian.librarianId} / pass=***`);
  console.log(`Admin: ${admin.email} / ID=${admin.adminId} / pass=***`);
  console.log(`Library Book ID: ${libBook._id} | P2P Book ID: ${p2pBook._id}`);

  if (process.env.E2E_SEED_META_FILE) {
    fs.writeFileSync(
      process.env.E2E_SEED_META_FILE,
      JSON.stringify({
        roster: [
          { name: r1.name, email: r1.email, usn: r1.usn, dob: r1.dob },
          { name: r2.name, email: r2.email, usn: r2.usn, dob: r2.dob },
          { name: r3.name, email: r3.email, usn: r3.usn, dob: r3.dob },
        ],
        completedStudent: { id: String(completedStudent._id), email: completedStudent.email, usn: completedStudent.usn, dob: completedStudent.dob, pass: studentPass },
        p2pOwner: { id: String(p2pOwner._id), email: p2pOwner.email, usn: p2pOwner.usn, dob: p2pOwner.dob, pass: studentPass },
        librarian: { id: String(librarian._id), email: librarian.email, librarianId: librarian.librarianId, pass: libPass },
        admin: { id: String(admin._id), email: admin.email, adminId: admin.adminId, pass: adminPass },
        books: { libraryBookId: String(libBook._id), p2pBookId: String(p2pBook._id) },
      }),
      "utf8"
    );
  }
}

async function main() {
  const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 30000 } });
  const memUri = mongod.getUri();
  process.env.MONGO_URI = memUri;

  // Write the ephemeral in-memory URI ONLY inside the temp export's .active_mongo_uri so
  // unmodified backend/config/db.js connects directly to MongoMemoryServer instead of port 27017.
  const activeUriFile = path.join(backendDir, "config/.active_mongo_uri");
  fs.writeFileSync(activeUriFile, memUri, "utf8");

  const mailServer = await startMailCaptureServer();

  // Stub Google OAuth2Client verification ONLY inside harness (never in repo backend)
  const { OAuth2Client } = require(path.join(backendDir, "node_modules/google-auth-library"));
  OAuth2Client.prototype.verifyIdToken = async function ({ idToken, audience }) {
    const raw = String(idToken || "");
    if (!raw.startsWith("E2E-ID-TOKEN:")) {
      throw new Error("Invalid E2E Google ID token");
    }
    const parsed = JSON.parse(Buffer.from(raw.slice("E2E-ID-TOKEN:".length), "base64").toString("utf8"));
    return {
      getPayload: () => ({
        iss: "https://accounts.google.com",
        aud: audience || process.env.GOOGLE_CLIENT_ID,
        email: parsed.email,
        email_verified: parsed.email_verified !== false,
        sub: parsed.sub || ("e2e-sub-" + parsed.email),
        name: parsed.name || "E2E Student",
      }),
    };
  };

  // Patch emailService in-process before server.js imports routes/controllers
  const emailService = require(path.join(backendDir, "services/emailService"));
  emailService.sendRawEmail = async (opts) => {
    const html = String(opts.html || "");
    const otpMatch = html.match(/\b(\d{6})\b/);
    const linkMatch = html.match(/href="([^"]*#set-password=[0-9a-fA-F]+)"/);
    capturedMails.push({
      to: String(opts.to || "").trim().toLowerCase(),
      subject: opts.subject || "",
      otp: otpMatch ? otpMatch[1] : null,
      setPasswordUrl: linkMatch ? linkMatch[1] : null,
      html,
      at: new Date().toISOString(),
    });
    return { success: true, messageId: "e2e-mail-" + Date.now(), provider: "e2e-capture", simulated: true };
  };

  // Force express app.listen inside unmodified server.js to bind 127.0.0.1 instead of 0.0.0.0
  let httpServer = null;
  const origListen = express.application.listen;
  express.application.listen = function (port, hostOrCb, cb) {
    if (typeof hostOrCb === "string") {
      httpServer = origListen.call(this, port, "127.0.0.1", cb);
    } else {
      httpServer = origListen.call(this, port, "127.0.0.1", hostOrCb);
    }
    return httpServer;
  };

  require(path.join(backendDir, "server.js"));

  // Wait until unmodified connectDB() connects Mongoose to MongoMemoryServer
  await new Promise((resolve) => {
    const t = setInterval(() => {
      if (mongoose.connection.readyState === 1) {
        clearInterval(t);
        resolve();
      }
    }, 100);
  });

  console.log(`HARNESS_DB_READY host=${mongoose.connection.host} db=${mongoose.connection.name} port=${process.env.PORT}`);
  await seedData();
  console.log(`E2E_HARNESS_READY http://127.0.0.1:${process.env.PORT}`);

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    try { if (httpServer) await new Promise((r) => httpServer.close(r)); } catch (e) {}
    try { if (mailServer) await new Promise((r) => mailServer.close(r)); } catch (e) {}
    try { await mongoose.disconnect(); } catch (e) {}
    try { await mongod.stop(); } catch (e) {}
    process.exit(0);
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Harness failed:", err);
  process.exit(1);
});
