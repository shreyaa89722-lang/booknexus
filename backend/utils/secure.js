const crypto = require("crypto");

const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const randomToken = () => crypto.randomBytes(32).toString("hex");
const randomOtp = () => String(crypto.randomInt(100000, 1000000));

const maskEmail = (e) => {
    if (!e || typeof e !== "string" || !e.includes("@")) return e || "";
    const [local, domain] = e.split("@");
    return local.slice(0, Math.min(4, local.length)) + "***@" + domain;
};

const maskUsn = (u) => {
    if (!u || typeof u !== "string") return "";
    return u.length <= 8
        ? "*".repeat(u.length)
        : u.slice(0, 3) + "*".repeat(u.length - 8) + u.slice(-5);
};

module.exports = {
    sha256,
    randomToken,
    randomOtp,
    maskEmail,
    maskUsn,
};
