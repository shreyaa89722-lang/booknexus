const jwt = require("jsonwebtoken");

if (!process.env.JWT_SECRET) {
  throw new Error("FATAL: JWT_SECRET environment variable is missing. Server refusing to start.");
}

const generateToken = (user) => {
  if (!user || (!user._id && !user.id)) {
    throw new Error("generateToken requires a valid user document");
  }

  const userId = String(user._id || user.id);
  const userRole = user.role;
  const tokenVersion = user.tokenVersion ?? 0;

  const payload = {
    id: userId,
    ...(userRole ? { role: userRole } : {}),
    tokenVersion,
    purpose: "session",
  };

  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "7d",
  });
};

const generateOnboardingToken = (user) => {
  if (!user || (!user._id && !user.id)) {
    throw new Error("generateOnboardingToken requires a valid user document");
  }

  const userId = String(user._id || user.id);
  const tokenVersion = user.tokenVersion ?? 0;

  const payload = {
    id: userId,
    role: "student",
    purpose: "onboarding",
    email: user.email,
    tokenVersion,
  };

  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: "30m",
  });
};

generateToken.generateToken = generateToken;
generateToken.generateOnboardingToken = generateOnboardingToken;

module.exports = generateToken;
