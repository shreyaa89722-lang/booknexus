/**
 * Backfill Roster Claims Script
 *
 * Scans MongoDB for registered student accounts and matches them with college roster entries
 * in `collegestudents`.
 *
 * SAFETY RULES:
 * - Defaults to DRY-RUN mode.
 * - Does NOT write anything to the database unless run with the explicit `--apply` flag.
 * - Never prints or logs credentials from .env.
 */

const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
// Load root .env and backend/.env
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const mongoose = require("mongoose");
const User = require("../models/user");
const CollegeStudent = require("../models/collegeStudent");

async function runBackfill() {
    const isApply = process.argv.includes("--apply");

    // Select Atlas URI if available, otherwise MONGO_URI
    const uri = (process.env.ATLAS_MONGO_URI && !process.env.ATLAS_MONGO_URI.includes("127.0.0.1") && !process.env.ATLAS_MONGO_URI.includes("localhost"))
        ? process.env.ATLAS_MONGO_URI
        : ((process.env.MONGO_URI && !process.env.MONGO_URI.includes("127.0.0.1") && !process.env.MONGO_URI.includes("localhost"))
            ? process.env.MONGO_URI
            : (process.env.ATLAS_MONGO_URI || process.env.MONGO_URI));

    if (!uri) {
        console.error("FATAL: MongoDB URI environment variable is missing.");
        process.exit(1);
    }

    // Connect to database
    await mongoose.connect(uri);
    const host = mongoose.connection.host || "unknown-host";
    const dbName = mongoose.connection.name || "unknown-db";

    console.log("====================================================");
    console.log("BOOKNEXUS: College Roster Claims Audit & Backfill");
    console.log("====================================================");
    console.log(`Connected Host:  ${host}`);
    console.log(`Database Name:   ${dbName}`);
    console.log(`Execution Mode:  ${isApply ? ">>> APPLY (WRITING CHANGES) <<<" : "DRY-RUN (READ-ONLY)"}`);
    console.log("====================================================\n");

    try {
        const students = await User.find({ role: "student" }).lean();
        const rosterRecords = await CollegeStudent.find({}).lean();

        console.log(`Total students in 'users':         ${students.length}`);
        console.log(`Total records in 'collegestudents': ${rosterRecords.length}\n`);

        const rosterByEmailAndUsn = new Map();
        for (const r of rosterRecords) {
            const key = `${(r.email || "").toLowerCase().trim()}::${(r.usn || "").toUpperCase().trim()}`;
            rosterByEmailAndUsn.set(key, r);
        }

        let alreadyClaimedCorrectly = 0;
        let claimsToUpdate = [];
        let unmatchedStudents = [];
        let conflictingClaims = [];

        for (const student of students) {
            const studentEmail = (student.email || "").toLowerCase().trim();
            const studentUsn = (student.usn || "").toUpperCase().trim();
            const key = `${studentEmail}::${studentUsn}`;

            const rosterMatch = rosterByEmailAndUsn.get(key);

            if (!rosterMatch) {
                unmatchedStudents.push({
                    id: String(student._id),
                    email: student.email,
                    usn: student.usn,
                    name: student.name,
                });
                continue;
            }

            if (rosterMatch.claimedBy) {
                if (String(rosterMatch.claimedBy) === String(student._id)) {
                    alreadyClaimedCorrectly++;
                } else {
                    conflictingClaims.push({
                        studentId: String(student._id),
                        rosterId: String(rosterMatch._id),
                        rosterEmail: rosterMatch.email,
                        currentClaimedBy: String(rosterMatch.claimedBy),
                    });
                }
            } else {
                claimsToUpdate.push({
                    rosterId: rosterMatch._id,
                    studentId: student._id,
                    email: rosterMatch.email,
                    usn: rosterMatch.usn,
                });
            }
        }

        console.log("--- AUDIT RESULTS ---");
        console.log(`✓ Already claimed correctly:     ${alreadyClaimedCorrectly}`);
        console.log(`⚡ Unclaimed matches to backfill: ${claimsToUpdate.length}`);
        console.log(`⚠️ Unmatched students (no roster): ${unmatchedStudents.length}`);
        console.log(`❌ Conflicting roster claims:     ${conflictingClaims.length}\n`);

        if (unmatchedStudents.length > 0) {
            console.log("Sample unmatched students in 'users':");
            unmatchedStudents.slice(0, 5).forEach((s) => {
                console.log(`  - [${s.id}] ${s.email} (${s.usn || "no USN"}) - ${s.name}`);
            });
            if (unmatchedStudents.length > 5) {
                console.log(`  ... and ${unmatchedStudents.length - 5} more.`);
            }
            console.log();
        }

        if (claimsToUpdate.length > 0) {
            console.log("Sample claims to backfill:");
            claimsToUpdate.slice(0, 5).forEach((c) => {
                console.log(`  - Roster ${c.email} (${c.usn}) -> User ${c.studentId}`);
            });
            if (claimsToUpdate.length > 5) {
                console.log(`  ... and ${claimsToUpdate.length - 5} more.`);
            }
            console.log();
        }

        if (!isApply) {
            console.log("====================================================");
            console.log("[DRY-RUN] No database writes were performed.");
            console.log("To apply these changes, run with the --apply flag.");
            console.log("====================================================");
        } else {
            console.log("Applying claims to database...");
            let updatedCount = 0;
            for (const item of claimsToUpdate) {
                await CollegeStudent.updateOne(
                    { _id: item.rosterId, claimedBy: null },
                    { $set: { claimedBy: item.studentId, claimedAt: new Date() } }
                );
                updatedCount++;
            }
            console.log(`✓ Successfully updated ${updatedCount} roster records.`);
        }

    } finally {
        await mongoose.disconnect();
    }
}

runBackfill().catch((err) => {
    console.error("Backfill script error:", err.message);
    process.exit(1);
});