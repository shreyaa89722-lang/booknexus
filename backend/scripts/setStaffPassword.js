require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const readline = require("readline");
const User = require("../models/user");

function ask(q, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => rl.output.write(s.includes(q) ? s : "*");
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); resolve(a); });
  });
}

(async () => {
  const email = (process.argv[2] || "").toLowerCase().trim();
  if (!email) throw new Error("Usage: node scripts/setStaffPassword.js <email>");
  const uri = process.env.ATLAS_MONGO_URI || process.env.MONGO_URI;
  await mongoose.connect(uri);
  console.log(`Database: ${mongoose.connection.host} / ${mongoose.connection.name}`);

  const user = await User.findOne({ email, role: { $in: ["admin", "librarian"] } });
  if (!user) throw new Error("No admin or librarian with that email");
  console.log(`Target: ${user.email} (${user.role})`);

  const pw = await ask("New password: ", true);
  const again = await ask("Repeat password: ", true);
  if (pw !== again) throw new Error("Passwords do not match");
  if (pw.length < 12 || !/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw))
    throw new Error("Use 12+ characters with upper case, lower case and a number");
  if ((await ask(`Type YES to change the password for ${user.email}: `)) !== "YES")
    throw new Error("Cancelled");

  const hash = await bcrypt.hash(pw, 10);
  await User.updateOne(
    { _id: user._id },
    { $set: { password: hash, passwordChangedAt: new Date() }, $inc: { tokenVersion: 1 } }
  );
  console.log("Password updated. Old sessions are now invalid.");
  await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
