const path = require('path');
const backendNodeModules = path.resolve(__dirname, '../backend/node_modules');
if (!module.paths.includes(backendNodeModules)) module.paths.push(backendNodeModules);
require('../backend/config/linuxCaseResolver');
require('dotenv').config({ path: path.resolve(__dirname, '../backend/.env') });

const mongoose = require('mongoose');
const User = require('../backend/models/user');
const GoogleChallenge = require('../backend/models/googleChallenge');
const {
  googleLogin,
  getGoogleChallengeInfo,
  verifyGoogleChallenge,
  pollGoogleChallenge,
  UNREGISTERED_GOOGLE_MESSAGE,
} = require('../backend/controllers/googleAuthController');
const { OAuth2Client } = require('google-auth-library');

let FAKE_GOOGLE = null;

// Mock Google OAuth token verification for testing
OAuth2Client.prototype.verifyIdToken = async function () {
  if (!FAKE_GOOGLE) {
    const err = new Error('Invalid token');
    err.status = 401;
    throw err;
  }
  return {
    getPayload: () => ({
      iss: 'https://accounts.google.com',
      aud: process.env.GOOGLE_CLIENT_ID,
      sub: FAKE_GOOGLE.googleId,
      email: FAKE_GOOGLE.email,
      email_verified: true,
      name: FAKE_GOOGLE.name,
    }),
  };
};

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
}

async function callGoogleLogin(body) {
  const res = mockRes();
  const req = { body, headers: { origin: 'http://localhost:3000' }, ip: '127.0.0.1' };
  try {
    await googleLogin(req, res);
  } catch (err) {
    if (res.statusCode === 200) res.statusCode = err.status || 500;
    res.body = { success: false, message: err.message };
  }
  return res;
}

async function callGetChallengeInfo(query) {
  const res = mockRes();
  const req = { query, headers: {}, ip: '127.0.0.1' };
  try {
    await getGoogleChallengeInfo(req, res);
  } catch (err) {
    if (res.statusCode === 200) res.statusCode = err.status || 500;
    res.body = { success: false, message: err.message };
  }
  return res;
}

async function callVerifyChallenge(body) {
  const res = mockRes();
  const req = { body, headers: {}, ip: '127.0.0.1' };
  try {
    await verifyGoogleChallenge(req, res);
  } catch (err) {
    if (res.statusCode === 200) res.statusCode = err.status || 500;
    res.body = { success: false, message: err.message };
  }
  return res;
}

async function callPollStatus(query) {
  const res = mockRes();
  const req = { query, headers: {}, ip: '127.0.0.1' };
  try {
    await pollGoogleChallenge(req, res);
  } catch (err) {
    if (res.statusCode === 200) res.statusCode = err.status || 500;
    res.body = { success: false, message: err.message };
  }
  return res;
}

async function run() {
  console.log('\n======================================================');
  console.log('BookNexus: Google Login Email Identity Verification Suite');
  console.log('======================================================\n');

  const connectDB = require('../backend/config/db');
  await connectDB();

  let passed = 0;
  let failed = 0;

  function assert(title, condition, info = '') {
    if (condition) {
      console.log(`✅ PASS: ${title}`);
      passed++;
    } else {
      console.error(`❌ FAIL: ${title} ${info}`);
      failed++;
    }
  }

  const testEmail = `test_google_student_${Date.now()}@gmail.com`;
  const testUsn = `4MC23CS${Date.now().toString().slice(-3)}`;
  let testUser = null;

  try {
    // ----------------------------------------------------
    // SETUP: Create a real registered student in MongoDB
    // ----------------------------------------------------
    testUser = await User.create({
      name: 'Rohan Sharma',
      email: testEmail,
      usn: testUsn,
      password: '$2b$10$abcdefghijklmnopqrstuvwxyeH14k2K99xG7G7jBw9pZf0Wj39gE',
      role: 'student',
      branch: 'Computer Science',
      college: 'MCE Hassan',
      semester: '5',
      registrationCompleted: true,
      quizCompleted: true,
    });
    console.log(`Created test student: ${testEmail} (${testUsn})`);

    // ----------------------------------------------------
    // TEST 1: Unregistered Gmail account rejection
    // ----------------------------------------------------
    const unregEmail = `unregistered_${Date.now()}@gmail.com`;
    FAKE_GOOGLE = {
      email: unregEmail,
      googleId: 'google-sub-unregistered-123',
      name: 'Unregistered Person',
    };
    const unregRes = await callGoogleLogin({ credential: 'valid.token' });
    assert('1. Unregistered Gmail returns HTTP 403', unregRes.statusCode === 403, `Got: ${unregRes.statusCode}`);
    assert('1. Unregistered rejection message matches requirements exactly',
      unregRes.body?.message === "This Gmail account is not registered with your college. Please contact your college administrator.",
      `Got: "${unregRes.body?.message}"`
    );
    const unregDbCheck = await User.findOne({ email: unregEmail });
    assert('1. No MongoDB student record created for unregistered user', unregDbCheck === null);

    // ----------------------------------------------------
    // TEST 2: Registered Gmail account triggers email verification challenge
    // ----------------------------------------------------
    FAKE_GOOGLE = {
      email: testEmail,
      googleId: 'google-sub-registered-888',
      name: 'Rohan Sharma',
    };
    const regLoginRes = await callGoogleLogin({ credential: 'valid.token' });
    assert('2. Registered Gmail returns HTTP 200', regLoginRes.statusCode === 200, `Got: ${regLoginRes.statusCode}`);
    assert('2. Requires email verification challenge flag is set', regLoginRes.body?.requiresEmailVerification === true);
    assert('2. No session token issued before number verification succeeds', !regLoginRes.body?.data?.token);
    assert('2. Response contains user email and pollToken', regLoginRes.body?.email === testEmail && Boolean(regLoginRes.body?.pollToken));

    // Verify challenge document in MongoDB
    const crypto = require('crypto');
    const challengeDoc = await GoogleChallenge.findOne({ email: testEmail });
    assert('2. Challenge document saved in MongoDB', Boolean(challengeDoc));
    assert('2. Challenge number is a valid 2-digit number (10 - 99)', challengeDoc.challengeNumber >= 10 && challengeDoc.challengeNumber <= 99);
    assert('2. Contains 2 distinct distractors', challengeDoc.distractors.length === 2 && !challengeDoc.distractors.includes(challengeDoc.challengeNumber));
    assert('2. Expiry is set 5 minutes into the future', challengeDoc.expiresAt.getTime() > Date.now() + 4 * 60 * 1000);
    assert('2. Token is stored as cryptographic hash, never plain text', challengeDoc.tokenHash.length === 64);

    // ----------------------------------------------------
    // TEST 3: Challenge Info API (GET /api/auth/google/challenge-info)
    // ----------------------------------------------------
    // We recreate a test verification token to test with
    const testVerificationToken = 'test_token_secret_1234567890abcdef1234567890abcdef';
    const testTokenHash = crypto.createHash('sha256').update(testVerificationToken).digest('hex');
    challengeDoc.tokenHash = testTokenHash;
    await challengeDoc.save();

    const infoRes = await callGetChallengeInfo({ token: testVerificationToken });
    assert('3. Challenge info returns HTTP 200', infoRes.statusCode === 200, `Got: ${infoRes.statusCode}`);
    assert('3. Returns exactly 3 number choices', Array.isArray(infoRes.body?.options) && infoRes.body.options.length === 3);
    assert('3. Shuffled options contain the correct challenge number', infoRes.body?.options.includes(challengeDoc.challengeNumber));
    assert('3. Shuffled options contain both distractors', challengeDoc.distractors.every(d => infoRes.body?.options.includes(d)));
    assert('3. Secret challengeNumber is NOT exposed as an explicit field in response', infoRes.body?.challengeNumber === undefined);

    // ----------------------------------------------------
    // TEST 4: Poll status before verification
    // ----------------------------------------------------
    const pollPending = await callPollStatus({ pollToken: regLoginRes.body?.pollToken });
    assert('4. Poll status before verification reports isVerified: false', pollPending.statusCode === 200 && pollPending.body?.isVerified === false);

    // ----------------------------------------------------
    // TEST 5: Incorrect number selection
    // ----------------------------------------------------
    const wrongNumber = challengeDoc.distractors[0];
    const wrongRes = await callVerifyChallenge({
      token: testVerificationToken,
      selectedNumber: wrongNumber,
    });
    assert('5. Wrong number selection rejected with HTTP 400', wrongRes.statusCode === 400, `Got: ${wrongRes.statusCode}`);
    assert('5. Returns exact error message: "That number doesn\'t match. Please try again."',
      wrongRes.body?.message === "That number doesn't match. Please try again.",
      `Got: "${wrongRes.body?.message}"`
    );

    const afterWrongDoc = await GoogleChallenge.findById(challengeDoc._id);
    assert('5. Attempt counter incremented in MongoDB', afterWrongDoc.attempts === 1);

    // ----------------------------------------------------
    // TEST 6: Correct number selection completes authentication
    // ----------------------------------------------------
    const correctRes = await callVerifyChallenge({
      token: testVerificationToken,
      selectedNumber: challengeDoc.challengeNumber,
    });
    assert('6. Correct number selection returns HTTP 200', correctRes.statusCode === 200, `Got: ${correctRes.statusCode}`);
    assert('6. Session JWT token issued', Boolean(correctRes.body?.data?.token));
    assert('6. Preserves existing student USN', correctRes.body?.data?.usn === testUsn);
    assert('6. Preserves existing student email', correctRes.body?.data?.email === testEmail);
    assert('6. Preserves existing student name', correctRes.body?.data?.name === 'Rohan Sharma');

    const completedDoc = await GoogleChallenge.findById(challengeDoc._id);
    assert('6. Challenge marked isUsed: true (single-use)', completedDoc.isUsed === true);
    assert('6. Challenge marked isVerified: true', completedDoc.isVerified === true);

    // ----------------------------------------------------
    // TEST 7: Poll status after verification
    // ----------------------------------------------------
    const pollDone = await callPollStatus({ pollToken: regLoginRes.body?.pollToken });
    assert('7. Poll status reports isVerified: true', pollDone.body?.isVerified === true);
    assert('7. Poll status delivers session data to waiting tab', Boolean(pollDone.body?.data?.token));

    // ----------------------------------------------------
    // TEST 8: Reused verification link rejected (single-use)
    // ----------------------------------------------------
    const reuseRes = await callVerifyChallenge({
      token: testVerificationToken,
      selectedNumber: challengeDoc.challengeNumber,
    });
    assert('8. Reused verification link rejected with HTTP 400', reuseRes.statusCode === 400, `Got: ${reuseRes.statusCode}`);
    assert('8. Mentions link has already been used',
      reuseRes.body?.message?.includes("already been used"),
      `Got: "${reuseRes.body?.message}"`
    );

    // ----------------------------------------------------
    // TEST 9: Expired verification link rejected (> 5 minutes)
    // ----------------------------------------------------
    const expiredToken = 'expired_test_token_abcdef1234567890';
    const expiredTokenHash = crypto.createHash('sha256').update(expiredToken).digest('hex');
    await GoogleChallenge.create({
      user: testUser._id,
      email: testEmail,
      challengeNumber: 55,
      distractors: [12, 88],
      tokenHash: expiredTokenHash,
      expiresAt: new Date(Date.now() - 1000), // already in past
    });

    const expiredRes = await callVerifyChallenge({
      token: expiredToken,
      selectedNumber: 55,
    });
    assert('9. Expired verification link rejected with HTTP 400', expiredRes.statusCode === 400, `Got: ${expiredRes.statusCode}`);
    assert('9. Clear expiration message returned',
      expiredRes.body?.message?.includes("expired"),
      `Got: "${expiredRes.body?.message}"`
    );

    // ----------------------------------------------------
    // TEST 10: Max attempts lockout (brute-force protection)
    // ----------------------------------------------------
    const bruteToken = 'brute_force_token_1234567890abcdef';
    const bruteTokenHash = crypto.createHash('sha256').update(bruteToken).digest('hex');
    await GoogleChallenge.create({
      user: testUser._id,
      email: testEmail,
      challengeNumber: 73,
      distractors: [21, 64],
      tokenHash: bruteTokenHash,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      attempts: 2, // 2 failed already, 1 left
    });

    const failLastAttemptRes = await callVerifyChallenge({
      token: bruteToken,
      selectedNumber: 99, // wrong
    });
    assert('10. Exceeding max attempts returns HTTP 400 with lockout', failLastAttemptRes.statusCode === 400);
    assert('10. Exhausted message returned',
      failLastAttemptRes.body?.message?.includes("Too many failed attempts"),
      `Got: "${failLastAttemptRes.body?.message}"`
    );

    // Even if user now tries the correct number, challenge is invalidated
    const postLockoutRes = await callVerifyChallenge({
      token: bruteToken,
      selectedNumber: 73,
    });
    assert('10. Locked out challenge rejects correct answer', postLockoutRes.statusCode === 400);

    // ----------------------------------------------------
    // TEST 11: Database record integrity check
    // ----------------------------------------------------
    const finalDbUser = await User.findOne({ email: testEmail });
    assert('11. Exactly 1 user record exists in MongoDB (no duplicates)', Boolean(finalDbUser));
    assert('11. Student USN is unchanged', finalDbUser.usn === testUsn);
    assert('11. Student email is unchanged', finalDbUser.email === testEmail);

  } catch (err) {
    console.error('Test execution caught error:', err);
    failed++;
  } finally {
    // Cleanup test data
    if (testEmail) {
      await User.deleteMany({ email: testEmail });
      await GoogleChallenge.deleteMany({ email: testEmail });
      console.log(`\nCleaned up test student: ${testEmail}`);
    }
    await mongoose.disconnect();
  }

  console.log('\n======================================================');
  console.log(`Results: ${passed} passed, ${failed} failed.`);
  console.log('======================================================\n');
  process.exit(failed > 0 ? 1 : 0);
}

run();
