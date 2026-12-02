/**
 * listIndexes.js - Read-only inspection of MongoDB indexes
 * Lists indexes for core auth, notification, catalog, rental, transaction, and audit collections.
 *
 * SAFETY:
 * - Read-only (never creates, drops, or syncs indexes).
 * - Uses MONGO_URI strictly from environment (never prints credentials).
 */

const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
const mongoose = require("mongoose");

const TARGET_COLLECTIONS = [
    "users",
    "collegestudents",
    "otpratelimits",
    "onetimecodes",
    "googlechallenges",
    "notifications",
    "books",
    "rentals",
    "transactions",
    "auditlogs",
];

async function run() {
    const uri = process.env.MONGO_URI;
    if (!uri) {
        console.error("FATAL: No MONGO_URI found in environment.");
        process.exit(1);
    }

    await mongoose.connect(uri);
    const host = mongoose.connection.host || "unknown-host";
    const dbName = mongoose.connection.name || "unknown-db";

    console.log("====================================================");
    console.log("BOOKNEXUS: Database Index Inspection (Read-Only)");
    console.log("====================================================");
    console.log(`Database Host: ${host}`);
    console.log(`Database Name: ${dbName}`);
    console.log("====================================================\n");

    const db = mongoose.connection.db;
    const collections = await db.listCollections().toArray();
    const existingNames = new Set(collections.map((c) => c.name));

    for (const collName of TARGET_COLLECTIONS) {
        console.log(`Collection: [${collName}]`);
        if (!existingNames.has(collName)) {
            console.log(`  (Collection does not exist yet)\n`);
            continue;
        }

        const indexes = await db.collection(collName).indexes();
        for (const idx of indexes) {
            const keyStr = Object.entries(idx.key)
                .map(([k, v]) => `${k}: ${v}`)
                .join(", ");
            const flags = [];
            if (idx.unique) flags.push("UNIQUE");
            if (idx.sparse) flags.push("SPARSE");
            if (idx.partialFilterExpression) flags.push(`PARTIAL(${JSON.stringify(idx.partialFilterExpression)})`);
            if (idx.expireAfterSeconds !== undefined) flags.push(`TTL(${idx.expireAfterSeconds}s)`);
            const flagStr = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
            console.log(`  - ${idx.name}: { ${keyStr} }${flagStr}`);
        }
        console.log();
    }

    await mongoose.disconnect();
}

run().catch((err) => {
    console.error("Error inspecting indexes:", err.message);
    process.exit(1);
});
