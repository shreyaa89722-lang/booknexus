const path = require('path');
const backendNodeModules = path.resolve(__dirname, '../backend/node_modules');
if (!module.paths.includes(backendNodeModules)) {
  module.paths.push(backendNodeModules);
}
require('../backend/config/linuxCaseResolver');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config({ path: path.resolve(__dirname, '../backend/.env') });

const User = require('../backend/models/user');
const { roleLogin } = require('../backend/controllers/authController');

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    }
  };
}

async function runTest() {
  console.log('\n--- TESTING ADMIN & LIBRARIAN ROLE-LOGIN BACKEND FLOW ---');
  const uri = process.env.ATLAS_MONGO_URI || process.env.MONGO_URI;
  await mongoose.connect(uri);

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✓ ${message}`);
      passed++;
    } else {
      console.error(`  ✗ FAIL: ${message}`);
      failed++;
    }
  }

  const dynamicAdminPass = process.env.TEST_ADMIN_PASSWORD || crypto.randomBytes(16).toString("hex");
  const dynamicLibPass = process.env.TEST_LIB_PASSWORD || crypto.randomBytes(16).toString("hex");

  try {
    // 1. Test Admin Login with booknexus.admin@gmail.com and ADMIN-001
    console.log('\n1. Testing Admin login with booknexus.admin@gmail.com and ADMIN-001...');
    const adminReq = {
      body: {
        email: 'booknexus.admin@gmail.com',
        identifier: 'ADMIN-001',
        password: dynamicAdminPass,
        role: 'admin'
      },
      headers: {},
      ip: '127.0.0.1'
    };
    const adminRes = createMockRes();
    await roleLogin(adminReq, adminRes);

    assert(adminRes.statusCode === 200, `Admin roleLogin returned status 200 (Got: ${adminRes.statusCode})`);
    assert(adminRes.body && adminRes.body.success === true, 'Admin roleLogin returns success: true');
    assert(adminRes.body && adminRes.body.data && adminRes.body.data.role === 'admin', 'Returned user role is "admin"');
    assert(adminRes.body && adminRes.body.data && !!adminRes.body.data.token, 'Issued valid JWT token for admin');

    // 2. Test Admin Login with wrong password
    console.log('\n2. Testing Admin login with invalid password...');
    const badPwReq = {
      body: {
        email: 'booknexus.admin@gmail.com',
        identifier: 'ADMIN-001',
        password: 'IncorrectPassword!',
        role: 'admin'
      },
      headers: {},
      ip: '127.0.0.1'
    };
    const badPwRes = createMockRes();
    try {
      await roleLogin(badPwReq, badPwRes);
    } catch (err) {
      badPwRes.statusCode = 401;
      badPwRes.body = { message: err.message };
    }
    assert(badPwRes.statusCode === 401, `Invalid password rejected with 401 (Got: ${badPwRes.statusCode})`);

    // 3. Test Librarian login with STAFF-LIB-01
    console.log('\n3. Testing Librarian login...');
    const libReq = {
      body: {
        email: 'librarian.test.payment@univ.edu',
        identifier: 'STAFF-LIB-01',
        password: dynamicLibPass,
        role: 'librarian'
      },
      headers: {},
      ip: '127.0.0.1'
    };
    const libRes = createMockRes();
    await roleLogin(libReq, libRes);

    assert(libRes.statusCode === 200, `Librarian roleLogin returned status 200 (Got: ${libRes.statusCode})`);
    assert(libRes.body && libRes.body.data && libRes.body.data.role === 'librarian', 'Returned user role is "librarian"');
    assert(libRes.body && libRes.body.data && !!libRes.body.data.token, 'Issued valid JWT token for librarian');

    // 4. Test Student attempting to sign in as Admin
    console.log('\n4. Testing unauthorized student account trying admin role...');
    const unauthReq = {
      body: {
        email: 'shreyaa89722@gmail.com',
        identifier: 'ADMIN-001',
        password: 'SomePassword#123',
        role: 'admin'
      },
      headers: {},
      ip: '127.0.0.1'
    };
    const unauthRes = createMockRes();
    try {
      await roleLogin(unauthReq, unauthRes);
    } catch (err) {
      unauthRes.statusCode = 403;
      unauthRes.body = { message: err.message };
    }
    assert(unauthRes.statusCode === 403, `Unauthorized student rejected with 403 (Got: ${unauthRes.statusCode})`);

    // 6. Test Admin login with exact credentials
    console.log('\n6. Testing Admin login with booknexus.admin@gmail.com and dynamicAdminPass...');
    const adminExactReq = {
      body: {
        email: 'booknexus.admin@gmail.com',
        identifier: 'ADMIN-001',
        password: dynamicAdminPass,
        role: 'admin'
      },
      headers: {},
      ip: '127.0.0.1'
    };
    const adminExactRes = createMockRes();
    await roleLogin(adminExactReq, adminExactRes);
    assert(adminExactRes.statusCode === 200, 'Admin login with dynamicAdminPass succeeds (200)');
    assert(adminExactRes.body && adminExactRes.body.data && adminExactRes.body.data.role === 'admin', 'Returned role is admin');
    assert(adminExactRes.body && adminExactRes.body.data && !!adminExactRes.body.data.token, 'Issued JWT token for Admin');

    // 7. Test Librarian login with exact credentials
    console.log('\n7. Testing Librarian login with booknexus.librarian@gmail.com and dynamicLibPass...');
    const libExactReq = {
      body: {
        email: 'booknexus.librarian@gmail.com',
        identifier: 'LIB-001',
        password: dynamicLibPass,
        role: 'librarian'
      },
      headers: {},
      ip: '127.0.0.1'
    };
    const libExactRes = createMockRes();
    await roleLogin(libExactReq, libExactRes);
    assert(libExactRes.statusCode === 200, 'Librarian login with dynamicLibPass succeeds (200)');
    assert(libExactRes.body && libExactRes.body.data && libExactRes.body.data.role === 'librarian', 'Returned role is librarian');
    assert(libExactRes.body && libExactRes.body.data && !!libExactRes.body.data.token, 'Issued JWT token for Librarian');

  } finally {
    await mongoose.disconnect();
    console.log(`\nResults: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }
}

runTest().catch(console.error);
