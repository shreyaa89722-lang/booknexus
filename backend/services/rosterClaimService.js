const mongoose = require("mongoose");
const User = require("../models/user");
const CollegeStudent = require("../models/collegeStudent");

const ORPHAN_AFTER_MS = 2 * 60 * 1000;

/**
 * Atomically claim a roster row for a new user id.
 * Used by BOTH registration paths (email OTP and Google).
 *
 * Returns { ok: true, roster, userId }
 *      or { ok: false, reason } where reason is one of:
 *         "not_found"   roster row missing or inactive
 *         "registered"  a real User already owns this row
 *         "in_progress" someone claimed it less than 2 minutes ago
 *         "lost_race"   the row kept changing under us
 *
 * The write is a compare-and-swap: the filter contains the exact values we
 * just read (claimedBy and claimedAt), so only one concurrent request can win.
 */
async function claimRosterRow(rosterId, userId = new mongoose.Types.ObjectId()) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const roster = await CollegeStudent.findOne({ _id: rosterId, active: true }).lean();
        if (!roster) return { ok: false, reason: "not_found" };

        let filter;
        if (!roster.claimedBy) {
            // Never claimed (null or missing).
            filter = { _id: roster._id, active: true, claimedBy: null };
        } else {
            // Claimed. A real user means it is taken for good.
            if (await User.exists({ _id: roster.claimedBy })) {
                return { ok: false, reason: "registered" };
            }
            // No such user. Only treat it as an orphan once it is old enough.
            const claimedAtMs = roster.claimedAt ? new Date(roster.claimedAt).getTime() : 0;
            if (Date.now() - claimedAtMs <= ORPHAN_AFTER_MS) {
                return { ok: false, reason: "in_progress" };
            }
            // Compare-and-swap on the exact orphan values we read.
            filter = {
                _id: roster._id,
                active: true,
                claimedBy: roster.claimedBy,
                claimedAt: roster.claimedAt || null,
            };
        }

        const won = await CollegeStudent.findOneAndUpdate(
            filter,
            { $set: { claimedBy: userId, claimedAt: new Date() } },
            { new: true }
        );
        if (won) return { ok: true, roster: won, userId };
        // Another request changed the row between our read and our write.
        // Loop: re-read and decide again with the new state.
    }
    return { ok: false, reason: "lost_race" };
}

/** Release a claim, but only if it is still ours. */
async function releaseRosterClaim(rosterId, userId) {
    await CollegeStudent.updateOne(
        { _id: rosterId, claimedBy: userId },
        { $set: { claimedBy: null, claimedAt: null } }
    );
}

module.exports = { claimRosterRow, releaseRosterClaim, ORPHAN_AFTER_MS };
