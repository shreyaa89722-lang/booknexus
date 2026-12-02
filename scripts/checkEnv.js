/**
 * checkEnv.js - Safe environment variable completeness verifier (never prints secret values).
 * Usage (run manually by operator): node scripts/checkEnv.js
 */
"use strict";

const path = require("path");
const fs = require("fs");
const backendNodeModules = path.resolve(__dirname, "../backend/node_modules");
if (!module.paths.includes(backendNodeModules)) {
  module.paths.push(backendNodeModules);
}

const dotenv = require("dotenv");
const backendEnvPath = path.resolve(__dirname, "../backend/.env");
const rootEnvPath = path.resolve(__dirname, "../.env");

if (fs.existsSync(backendEnvPath)) {
  dotenv.config({ path: backendEnvPath });
}
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

const REQUIRED_KEYS = [
  "MONGO_URI",
  "JWT_SECRET",
  "JWT_EXPIRES_IN",
  "NODE_ENV",
  "PORT",
  "CLIENT_URL",
  "GOOGLE_CLIENT_ID",
  "RESEND_API_KEY",
];

const OPTIONAL_OR_DEV_KEYS = [
  "RESEND_TEST_RECIPIENT",
  "FROM_EMAIL",
  "FINE_PER_DAY",
];

const DEPRECATED_KEYS = [
  "ATLAS_MONGO_URI",
  "MONGODB_URI",
];

function summarizeHost(uri) {
  try {
    const clean = String(uri || "").trim();
    const afterAt = clean.includes("@") ? clean.split("@")[1] : clean.replace(/^mongodb(\+srv)?:\/\//, "");
    return afterAt.split("?")[0] || "(unparsed)";
  } catch (e) {
    return "(unparsed)";
  }
}

function main() {
  console.log("====================================================");
  console.log("BOOKNEXUS: Environment Variable Audit (Masked)");
  console.log("====================================================");
  console.log("Loaded backend/.env:", fs.existsSync(backendEnvPath) ? "yes" : "no");
  console.log("Loaded .env:        ", fs.existsSync(rootEnvPath) ? "yes" : "no\n");

  let problems = 0;

  for (const key of REQUIRED_KEYS) {
    const raw = process.env[key];
    if (!raw || !String(raw).trim()) {
      console.log(`  [MISSING] ${key}`);
      problems++;
      continue;
    }
    const val = String(raw).trim();
    if (key === "MONGO_URI") {
      const isAtlas = val.startsWith("mongodb+srv://");
      console.log(`  [OK]      ${key}: SET (${isAtlas ? "SRV" : "standard"} -> ${summarizeHost(val)})`);
    } else if (key === "JWT_SECRET") {
      const strong = val.length >= 32;
      if (!strong) problems++;
      console.log(`  [${strong ? "OK" : "WEAK"} ]   ${key}: SET (length=${val.length}${strong ? "" : ", recommend >= 32 chars"})`);
    } else if (key === "RESEND_API_KEY" || key === "GOOGLE_CLIENT_ID") {
      console.log(`  [OK]      ${key}: SET (length=${val.length})`);
    } else {
      console.log(`  [OK]      ${key}: ${val}`);
    }
  }

  console.log("\nOptional / Feature Keys:");
  for (const key of OPTIONAL_OR_DEV_KEYS) {
    const val = process.env[key];
    console.log(`  ${val ? "[SET]" : "[---]"}     ${key}${val ? ` (length=${String(val).trim().length})` : ""}`);
  }

  console.log("\nDeprecated Key Check (remove from .env if present):");
  for (const key of DEPRECATED_KEYS) {
    if (process.env[key]) {
      console.log(`  [WARN]    ${key} is still set; remove it so only MONGO_URI is used.`);
      problems++;
    } else {
      console.log(`  [OK]      ${key} not set`);
    }
  }

  console.log("====================================================");
  process.exit(problems > 0 ? 1 : 0);
}

main();
