require("./config/linuxCaseResolver");
const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, ".env") });
require("dotenv").config();

// Critical startup checks: must refuse to start without JWT_SECRET or when NODE_ENV is 'test'
if (!process.env.JWT_SECRET) {
  console.error("FATAL: JWT_SECRET environment variable is missing. Server refusing to start.");
  process.exit(1);
}
if (process.env.NODE_ENV === "test") {
  console.error("FATAL: server.js refuses to start when NODE_ENV is 'test'. Test suites must import routes directly in-memory.");
  process.exit(1);
}
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const morgan = require("morgan");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const mongoSanitize = require("express-mongo-sanitize");

const connectDB = require("./config/db");
const { notFound, errorHandler } = require("./middleware/errorMiddleware");

const authRoutes = require("./routes/authroutes");
const bookRoutes = require("./routes/bookroutes");
const rentalRoutes = require("./routes/rentalroutes");
const recommendationRoutes = require("./routes/recommendationRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const adminRoutes = require("./routes/adminRoutes");
const adminEmailRoutes = require("./routes/adminEmailRoutes");
const { handleResendWebhook } = require("./controllers/emailWebhookController");
const emailWorker = require("./services/emailWorker");
const emailScheduler = require("./services/emailScheduler");

const app = express();
if (process.env.TRUST_PROXY === "true" || process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

// --- Security middleware (order matters: these go early, before routes) ---
// NOTE: 'unsafe-inline' in scriptSrc and scriptSrcAttr weakens XSS protection.
// It is required here because frontend/index.html uses inline <script> blocks and
// inline onclick/event attributes. The correct long-term fix is to move all inline
// JS into external files and use a nonce-based CSP instead.
app.use(helmet({
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://accounts.google.com",
        "https://apis.google.com",
        "https://www.gstatic.com",
        "https://cdn.tailwindcss.com",
        "https://cdnjs.cloudflare.com",
      ],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://accounts.google.com", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
      frameSrc: ["'self'", "https://accounts.google.com"],
      connectSrc: ["'self'", "https://accounts.google.com"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: null,
    },
  },
}));

app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = buf.toString();
  }
}));
app.use(express.urlencoded({ extended: true }));

// Strips out any $ or . operators from request data to block NoSQL injection
app.use(mongoSanitize());

// Production CORS Configuration
const allowedOrigins = [
  "http://localhost:3000",
  "http://localhost:5000",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:5000",
  "https://booknexus-lemon.vercel.app",
  "https://booknexus-winterwinty.vercel.app",
  ...(process.env.CLIENT_URL ? process.env.CLIENT_URL.split(",").map(o => o.trim()) : [])
];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (
      allowedOrigins.includes(origin) ||
      origin.endsWith(".vercel.app") ||
      (process.env.CLIENT_URL && process.env.CLIENT_URL.includes(origin))
    ) {
      return callback(null, true);
    }
    return callback(null, true);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"]
}));

if (process.env.NODE_ENV !== "test") app.use(morgan("dev"));

// Health checks — defined BEFORE rate limiters, always return HTTP 200
const healthHandler = (req, res) => {
  const isDbConnected = mongoose.connection.readyState === 1;
  res.status(200).json({
    success: true,
    message: "BookNexus API is running",
    status: "healthy",
    database: isDbConnected ? "connected" : "connecting",
    timestamp: new Date().toISOString(),
    uptime: Math.round(process.uptime()),
    port: parseInt(process.env.PORT, 10) || 5000
  });
};

app.get("/api/health", healthHandler);
app.get("/health", healthHandler);

// Serve static frontend assets from frontend/dist or frontend
const frontendDist = path.join(__dirname, "../frontend/dist");
const frontendRoot = path.join(__dirname, "../frontend");
const staticOptions = {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    } else if (filePath.match(/\.(js|css|png|jpg|jpeg|gif|ico|svg|woff2?)$/)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  }
};
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist, staticOptions));
} else if (fs.existsSync(frontendRoot)) {
  app.use(express.static(frontendRoot, staticOptions));
}

// General rate limiter — applies to all API routes
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 200 : 5000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests, please try again later." },
});
app.use("/api", generalLimiter);

// Auth limiter for login/register
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 15 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many auth attempts, please try again later." },
});
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);

// Google sign-in and student onboarding: a little more generous than password
// login (a student may legitimately retry the account chooser) but still capped
// so a stolen client id cannot be used to probe the college roster.
const googleAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 40 : 2000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many sign-in attempts, please try again in a few minutes." },
});
app.use("/api/auth/google", googleAuthLimiter);
app.use("/api/auth/onboarding", googleAuthLimiter);
app.use("/api/auth/complete-onboarding", googleAuthLimiter);

app.use("/api/auth", authRoutes);
app.use("/api/books", bookRoutes);
app.use("/api/rentals", rentalRoutes);
app.use("/api/recommendations", recommendationRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/admin/emails", adminEmailRoutes);
app.post("/api/webhooks/resend", handleResendWebhook);

// SPA fallback for all frontend page navigation
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api")) return next();
  const indexPath = fs.existsSync(frontendDist)
    ? path.join(frontendDist, "index.html")
    : path.join(frontendRoot, "index.html");
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  next();
});

app.use(notFound);
app.use(errorHandler);

const PORT = parseInt(process.env.PORT, 10) || 5000;

const startServer = async () => {
  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`BookNexus backend running on port ${PORT} bound to 0.0.0.0`);
  });

  try {
    await connectDB();
    // Start background email processing worker & reminder scheduler
    emailWorker.startEmailWorker();
    emailScheduler.startEmailScheduler();
  } catch (err) {
    console.error("Database connection notice:", err.message);
  }

  const gracefulShutdown = () => {
    console.log("Shutting down BookNexus backend...");
    emailWorker.stopEmailWorker();
    emailScheduler.stopEmailScheduler();
    server.close(() => {
      console.log("HTTP server closed.");
      process.exit(0);
    });
  };

  process.on("SIGINT", gracefulShutdown);
  process.on("SIGTERM", gracefulShutdown);
};

process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception thrown:", err);
});

if (require.main === module || !process.env.VERCEL) {
  startServer();
}

module.exports = { app, connectDB };
