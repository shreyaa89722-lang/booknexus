/**
 * Precise timing measurement of /start route against mongodb-memory-server.
 * Run: node backend/scripts/measureStartTiming.js
 */
const path = require("path");
const backendNodeModules = path.resolve(__dirname, "../node_modules");
if (!module.paths.includes(backendNodeModules)) {
    module.paths.push(backendNodeModules);
}
if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = require("crypto").randomBytes(32).toString("hex");
}
process.env.NODE_ENV = "test";

const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const CollegeStudent = require("../models/collegeStudent");
const OtpRateLimit = require("../models/OtpRateLimit");
const OneTimeCode = require("../models/OneTimeCode");
const User = require("../models/user");
const emailService = require("../services/emailService");
emailService.sendRawEmail = async () => ({ success: true, ok: true });

const authRoutes = require("../routes/authroutes");

function median(values) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const half = Math.floor(sorted.length / 2);
    if (sorted.length % 2) return sorted[half];
    return (sorted[half - 1] + sorted[half]) / 2.0;
}

async function runBenchmark(floorMs, rounds = 30) {
    process.env.REGISTER_START_MIN_MS = String(floorMs);
    console.log(`\n============================================================`);
    console.log(`BENCHMARK RUN: REGISTER_START_MIN_MS = ${floorMs}ms (${rounds} iterations each)`);
    console.log(`============================================================`);

    const eligibleTimes = [];
    const ineligibleTimes = [];

    // Eligible test email
    const eligibleEmail = "timings.student@college.edu";
    await CollegeStudent.deleteMany({ email: eligibleEmail });
    await CollegeStudent.create({
        email: eligibleEmail,
        name: "Timing Test Student",
        usn: "4MC23CB999",
        active: true,
    });

    // Run Eligible
    for (let i = 0; i < rounds; i++) {
        // Reset rate limits between calls so no 429
        await OtpRateLimit.deleteMany({});
        await OneTimeCode.deleteMany({});

        const t0 = process.hrtime.bigint();
        const res = await postStart(eligibleEmail, "4MC23CB999");
        const t1 = process.hrtime.bigint();
        if (i === 0) console.log("ELIGIBLE SAMPLE RESPONSE:", res.status, res.body);
        const ms = Number(t1 - t0) / 1e6;
        eligibleTimes.push(ms);
    }

    // Run Ineligible
    for (let i = 0; i < rounds; i++) {
        await OtpRateLimit.deleteMany({});
        await OneTimeCode.deleteMany({});

        const ineligibleEmail = `ghost.${i}@unregistered.edu`;
        const t0 = process.hrtime.bigint();
        const res = await postStart(ineligibleEmail, "4MC23CB000");
        const t1 = process.hrtime.bigint();
        if (i === 0) console.log("INELIGIBLE SAMPLE RESPONSE:", res.status, res.body);
        const ms = Number(t1 - t0) / 1e6;
        ineligibleTimes.push(ms);
    }

    const minElig = Math.min(...eligibleTimes).toFixed(2);
    const medElig = median(eligibleTimes).toFixed(2);
    const maxElig = Math.max(...eligibleTimes).toFixed(2);

    const minInelig = Math.min(...ineligibleTimes).toFixed(2);
    const medInelig = median(ineligibleTimes).toFixed(2);
    const maxInelig = Math.max(...ineligibleTimes).toFixed(2);

    console.log(`ELIGIBLE (${rounds} requests):   Min = ${minElig}ms | Median = ${medElig}ms | Max = ${maxElig}ms`);
    console.log(`INELIGIBLE (${rounds} requests): Min = ${minInelig}ms | Median = ${medInelig}ms | Max = ${maxInelig}ms`);
    console.log(`DELTA (Median): ${Math.abs(medElig - medInelig).toFixed(2)}ms`);
}

let server, port, baseUrl;
async function postStart(email, usn) {
    return new Promise((resolve, reject) => {
        const payload = JSON.stringify({ email, usn });
        const req = http.request(baseUrl + "/student/register/start", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
            },
        }, (res) => {
            let data = "";
            res.on("data", chunk => data += chunk);
            res.on("end", () => resolve({ status: res.statusCode, body: data }));
        });
        req.on("error", reject);
        req.write(payload);
        req.end();
    });
}

(async () => {
    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await User.init();
    await CollegeStudent.init();
    await OtpRateLimit.init();
    await OneTimeCode.init();

    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);

    server = http.createServer(app);
    await new Promise(r => server.listen(0, r));
    port = server.address().port;
    baseUrl = `http://127.0.0.1:${port}/api/auth`;

    try {
        await runBenchmark(1500, 30);
        await runBenchmark(1000, 30);

        console.log("\n--- Testing Over-Floor Warning Notice ---");
        // Force an operation to exceed floor (set floor to 5ms)
        process.env.REGISTER_START_MIN_MS = "5";
        await OtpRateLimit.deleteMany({});
        await postStart("warning.check@college.edu", "4MC23CB888");
    } finally {
        server.close();
        await mongoose.disconnect();
        await mongod.stop();
    }
})();
