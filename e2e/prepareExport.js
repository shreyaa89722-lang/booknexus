/**
 * Prepares an isolated clean export of HEAD outside OneDrive.
 * Proves no .env file exists in the exported tree and runs `npm ci` in backend/.
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const REPO_ROOT = path.resolve(__dirname, "..");
const EXPORT_DIR = process.env.E2E_EXPORT_DIR || path.join(os.tmpdir(), "booknexus-e2e");

function main() {
  if (fs.existsSync(EXPORT_DIR)) {
    fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(EXPORT_DIR, { recursive: true });

  console.log(`Exporting HEAD to ${EXPORT_DIR} ...`);
  const tarPath = path.join(os.tmpdir(), "booknexus-head.tar");
  execSync(`git archive --format=tar --output="${tarPath}" HEAD`, { cwd: REPO_ROOT, stdio: "inherit" });
  execSync(`tar -xf "${tarPath}" -C "${EXPORT_DIR}"`, { stdio: "inherit" });
  fs.unlinkSync(tarPath);

  console.log("Root entries in clean export:", fs.readdirSync(EXPORT_DIR).join(", "));
  const backendEntries = fs.readdirSync(path.join(EXPORT_DIR, "backend"));
  console.log("backend/ entries in clean export:", backendEntries.join(", "));
  if (backendEntries.includes(".env") || fs.existsSync(path.join(EXPORT_DIR, ".env"))) {
    throw new Error("ABORT: .env unexpectedly found in clean export!");
  }
  console.log("Confirmed: NO .env file exists in clean export.");

  console.log("Running npm ci in exported backend/ ...");
  execSync("npm ci", { cwd: path.join(EXPORT_DIR, "backend"), stdio: "inherit" });
  console.log("Clean export ready at:", EXPORT_DIR);
}

main();
