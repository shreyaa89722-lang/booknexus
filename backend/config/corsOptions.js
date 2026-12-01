/**
 * Strict exact-match CORS configuration.
 * - Reads CLIENT_URL as a comma-separated list and strips trailing slashes.
 * - Adds local dev origins (http://localhost:5000, http://localhost:5173, http://127.0.0.1:5000)
 *   only when NODE_ENV is not "production".
 * - Uses strict === comparison via Array.prototype.includes; never falls back to allow-all.
 * - Sets credentials: false because auth uses Authorization: Bearer tokens, not cookies.
 */

function getAllowedOrigins(env = process.env) {
  const fromEnv = String(env.CLIENT_URL || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  const devOrigins =
    env.NODE_ENV !== "production"
      ? ["http://localhost:5000", "http://localhost:5173", "http://127.0.0.1:5000"]
      : [];

  return Array.from(new Set([...fromEnv, ...devOrigins]));
}

function createCorsOptions(env = process.env) {
  const allowedOrigins = getAllowedOrigins(env);
  return {
    origin(origin, cb) {
      if (!origin) return cb(null, true); // no Origin header: same-origin, curl
      const cleanOrigin = String(origin).replace(/\/+$/, "");
      return cb(null, allowedOrigins.some((allowed) => allowed === cleanOrigin));
    },
    credentials: false,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  };
}

module.exports = { getAllowedOrigins, createCorsOptions };
