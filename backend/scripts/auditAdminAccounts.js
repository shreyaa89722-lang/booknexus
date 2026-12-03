/**
 * Read-only audit of admin accounts in MongoDB.
 * Detects duplicate adminId values, placeholder accounts, and suspension status.
 * Run: node backend/scripts/auditAdminAccounts.js
 */
const mongoose = require("mongoose");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const MONGO_URI = process.env.MONGO_URI;

if (!MONGO_URI) {
    console.error("Error: MONGO_URI environment variable is not defined.");
    process.exit(1);
}

const User = require("../models/user");

(async () => {
    try {
        console.log("Connecting to database in read-only audit mode...");
        await mongoose.connect(MONGO_URI, { readPreference: "secondaryPreferred" });
        console.log(`Connected to: ${mongoose.connection.host}/${mongoose.connection.name}`);

        const admins = await User.find({
            $or: [{ role: "admin" }, { adminId: { $exists: true, $ne: null } }],
        })
            .select("_id name email role adminId accountStatus createdAt lastLoginAt")
            .sort({ createdAt: 1 })
            .lean();

        console.log(`\n======================================================`);
        console.log(` ADMIN ACCOUNT AUDIT REPORT (${admins.length} Total Accounts Found)`);
        console.log(`======================================================\n`);

        const idMap = new Map();
        const testAccounts = [];

        admins.forEach((admin, idx) => {
            console.log(`[${idx + 1}] ID: ${admin._id}`);
            console.log(`    Name:          ${admin.name}`);
            console.log(`    Email:         ${admin.email}`);
            console.log(`    Admin ID:      ${admin.adminId || "(None set)"}`);
            console.log(`    Role:          ${admin.role}`);
            console.log(`    Status:        ${admin.accountStatus}`);
            console.log(`    Created:       ${admin.createdAt ? admin.createdAt.toISOString() : "Unknown"}`);
            console.log(`    Last Login:    ${admin.lastLoginAt ? admin.lastLoginAt.toISOString() : "Never"}`);

            // Track duplicates
            if (admin.adminId) {
                const list = idMap.get(admin.adminId) || [];
                list.push(admin);
                idMap.set(admin.adminId, list);
            }

            // Detect test accounts
            if (
                admin.email.includes(".test") ||
                admin.email.includes("example.com") ||
                admin.email.includes("test@") ||
                admin.name.toLowerCase().includes("test")
            ) {
                testAccounts.push(admin);
            }
            console.log("------------------------------------------------------");
        });

        console.log("\n[DUPLICATE ADMIN ID CHECK]");
        let hasDuplicates = false;
        idMap.forEach((list, adminId) => {
            if (list.length > 1) {
                hasDuplicates = true;
                console.log(`  ⚠ DUPLICATE DETECTED: adminId "${adminId}" is shared by ${list.length} accounts:`);
                list.forEach((u) => console.log(`     - ${u.email} (${u._id}) [Status: ${u.accountStatus}]`));
            }
        });
        if (!hasDuplicates) {
            console.log("  ✓ No duplicate adminId values found.");
        }

        console.log("\n[TEST / PLACEHOLDER ACCOUNT CHECK]");
        if (testAccounts.length > 0) {
            console.log(`  ⚠ Found ${testAccounts.length} test/placeholder admin accounts:`);
            testAccounts.forEach((u) => console.log(`     - ${u.email} (${u.name}) [Status: ${u.accountStatus}]`));
        } else {
            console.log("  ✓ No test/placeholder admin accounts detected.");
        }

        console.log("\n[RECOMMENDATIONS]");
        if (hasDuplicates) {
            console.log("  - Remap or remove duplicate adminId assignments to enforce uniqueness.");
        }
        testAccounts.forEach((u) => {
            if (u.accountStatus !== "suspended") {
                console.log(`  - Set accountStatus to 'suspended' for unused test account: ${u.email}`);
            }
        });
        if (!hasDuplicates && testAccounts.every((u) => u.accountStatus === "suspended")) {
            console.log("  - All admin accounts appear healthy and verified.");
        }

        console.log("\nAudit complete. No database modifications were made.");
    } catch (err) {
        console.error("Audit failed:", err.message);
    } finally {
        await mongoose.disconnect();
    }
})();
