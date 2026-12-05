/**
 * Automated Verification Suite for Gradual Bcrypt-to-Clerk Migration
 * Covers all 20 required scenarios using mocked Clerk APIs & in-memory stores.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";
import User from "../src/models/user.model.js";
import { checkAuth, migrateLegacyLogin } from "../src/controllers/auth.controller.js";
import { createMigrateRateLimiter } from "../src/middleware/rateLimit.middleware.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createMockUserStore(initialUsers = []) {
  const users = initialUsers.map((u) => ({ ...u }));

  function applySelect(doc, selectStr) {
    if (!doc) return null;
    const copy = { ...doc };
    if (!selectStr || !selectStr.includes("+password")) {
      delete copy.password;
    }
    if (!selectStr || !selectStr.includes("+migratingAt")) {
      delete copy.migratingAt;
    }
    if (!selectStr || !selectStr.includes("+migrationLockToken")) {
      delete copy.migrationLockToken;
    }
    return copy;
  }

  const UserModel = {
    _users: users,
    findOne: (query) => {
      const found =
        users.find((u) => {
          if (query.email !== undefined && u.email !== query.email) return false;
          if (query.clerkId !== undefined && u.clerkId !== query.clerkId) return false;
          return true;
        }) || null;
      const chain = {
        select: async (selectStr) => applySelect(found, selectStr),
        then: (resolve) => resolve(applySelect(found, "")),
      };
      return chain;
    },
    findOneAndUpdate: (filter, update) => {
      const found = users.find((u) => {
        if (filter._id && u._id.toString() !== filter._id.toString()) return false;
        if (filter.$or) {
          const ok = filter.$or.some((b) => {
            if (b.migratingAt === null) return u.migratingAt === null;
            if (b.migratingAt?.$exists === false) return u.migratingAt === undefined;
            if (b.migratingAt?.$lt) return u.migratingAt && new Date(u.migratingAt) < b.migratingAt.$lt;
            return false;
          });
          if (!ok) return false;
        }
        return true;
      });
      if (found && update.$set) {
        Object.assign(found, update.$set);
      }
      const chain = {
        select: async (selectStr) => applySelect(found || null, selectStr),
        then: (resolve) => resolve(applySelect(found || null, "")),
      };
      return chain;
    },
    updateOne: async (filter, update) => {
      const found = users.find((u) => {
        if (u._id.toString() !== filter._id.toString()) return false;
        if (
          filter.migrationLockToken !== undefined &&
          u.migrationLockToken !== filter.migrationLockToken
        ) {
          return false;
        }
        return true;
      });
      if (!found) return { modifiedCount: 0 };
      if (update.$set) Object.assign(found, update.$set);
      if (update.$unset) {
        for (const key of Object.keys(update.$unset)) {
          delete found[key];
        }
      }
      return { modifiedCount: 1 };
    },
  };

  return UserModel;
}

function createMockClerkClient({
  usersList = [],
  onCreateUser,
  onUpdateUser,
  onCreateSignInToken,
} = {}) {
  const createdUsers = [];
  const updatedUsers = [];
  const issuedTokens = [];

  return {
    _createdUsers: createdUsers,
    _updatedUsers: updatedUsers,
    _issuedTokens: issuedTokens,
    users: {
      getUser: async (id) => usersList.find((u) => u.id === id) || null,
      getUserList: async ({ emailAddress }) => {
        const target = (emailAddress?.[0] || "").toLowerCase();
        return usersList.filter((u) =>
          (u.emailAddresses || []).some(
            (e) => e.emailAddress.toLowerCase() === target
          )
        );
      },
      createUser: async (params) => {
        if (onCreateUser) return onCreateUser(params);
        const created = {
          id: `user_clerk_new_${createdUsers.length + 1}`,
          ...params,
          passwordEnabled: true,
        };
        createdUsers.push(created);
        usersList.push({
          id: created.id,
          externalId: params.externalId,
          passwordEnabled: true,
          emailAddresses: [
            {
              emailAddress: params.emailAddress[0],
              verification: { status: "unverified" },
            },
          ],
        });
        return created;
      },
      updateUser: async (id, params) => {
        if (onUpdateUser) return onUpdateUser(id, params);
        updatedUsers.push({ id, params });
        const found = usersList.find((u) => u.id === id);
        if (found && params.password) found.passwordEnabled = true;
        return found;
      },
    },
    signInTokens: {
      createSignInToken: async (params) => {
        if (onCreateSignInToken) return onCreateSignInToken(params);
        const tok = {
          id: `tok_${issuedTokens.length + 1}`,
          token: `ticket_secret_${issuedTokens.length + 1}`,
          ...params,
        };
        issuedTokens.push(tok);
        return tok;
      },
    },
  };
}

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: GRADUAL BCRYPT-TO-CLERK MIGRATION TESTS");
  console.log("=================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      failed++;
    }
  }

  const legacyHash = await bcrypt.hash("oldpass123", 10);

  // TEST 1 & 5 & 6 & 15 & 16 & 20: Correct legacy password -> Clerk digest + reserved email + ticket (stale MFA) + _id preserved + hash removed
  console.log("TEST 1/5/6/15/16/20: Correct legacy password migration");
  {
    const UserModel = createMockUserStore([
      {
        _id: "mongo_legacy_1",
        email: "alice@pulse.chat",
        fullName: "Alice Legacy",
        password: legacyHash,
        clerkId: null,
        migratingAt: null,
      },
    ]);
    const clerkClient = createMockClerkClient();
    const res = createMockRes();

    await migrateLegacyLogin(
      { body: { email: "  Alice@Pulse.Chat ", password: "oldpass123" } },
      res,
      { UserModel, clerkClient }
    );

    assert(res.statusCode === 200, "Correct legacy password returns 200");
    assert(Boolean(res.body?.ticket), "Returns Clerk sign-in ticket");
    assert(!("password" in (res.body || {})), "Response never exposes password hash");

    const created = clerkClient._createdUsers[0];
    assert(created.passwordDigest === legacyHash, "Imports existing bcrypt digest into Clerk");
    assert(created.passwordHasher === "bcrypt", "Uses passwordHasher: 'bcrypt'");
    assert(created.externalId === "mongo_legacy_1", "Sets externalId to existing MongoDB _id");
    assert(
      JSON.stringify(created.emailAddressIdentificationStatus) === JSON.stringify(["reserved"]),
      "Creates Clerk email with emailAddressIdentificationStatus: ['reserved']"
    );
    assert(created.skipPasswordChecks === true, "Passes skipPasswordChecks: true");

    const tokenCall = clerkClient._issuedTokens[0];
    assert(tokenCall.expiresInSeconds === 60, "Ticket expires in 60 seconds");
    assert(tokenCall.secondFactorVerification === "stale", "Preserves MFA via secondFactorVerification: 'stale'");

    const updatedMongo = UserModel._users[0];
    assert(updatedMongo._id === "mongo_legacy_1", "Preserves existing MongoDB _id");
    assert(updatedMongo.clerkId === created.id, "Records Clerk ID on existing MongoDB User");
    assert(!("password" in updatedMongo), "Removes legacy bcrypt hash from MongoDB");
  }

  // TEST 2: Incorrect legacy password
  console.log("\nTEST 2: Incorrect legacy password");
  {
    const UserModel = createMockUserStore([
      { _id: "m2", email: "bob@pulse.chat", fullName: "Bob", password: legacyHash, clerkId: null },
    ]);
    const clerkClient = createMockClerkClient();
    const res = createMockRes();
    await migrateLegacyLogin({ body: { email: "bob@pulse.chat", password: "wrong" } }, res, {
      UserModel,
      clerkClient,
    });
    assert(res.statusCode === 401, "Wrong legacy password returns 401");
    assert(clerkClient._createdUsers.length === 0, "No Clerk user created on wrong password");
  }

  // TEST 3 & 4: Unknown email & missing legacy password hash
  console.log("\nTEST 3/4: Unknown email & missing legacy password hash");
  {
    const UserModel = createMockUserStore([
      { _id: "m3", email: "nopass@pulse.chat", fullName: "Google Only", clerkId: null },
    ]);
    const clerkClient = createMockClerkClient();

    const resUnknown = createMockRes();
    await migrateLegacyLogin({ body: { email: "unknown@pulse.chat", password: "oldpass123" } }, resUnknown, {
      UserModel,
      clerkClient,
    });
    assert(resUnknown.statusCode === 401, "Unknown email returns generic 401");

    const resNoPass = createMockRes();
    await migrateLegacyLogin({ body: { email: "nopass@pulse.chat", password: "oldpass123" } }, resNoPass, {
      UserModel,
      clerkClient,
    });
    assert(resNoPass.statusCode === 401, "Missing legacy password hash returns generic 401");
    assert(resUnknown.body.message === resNoPass.body.message, "Uniform error message prevents account enumeration");
  }

  // TEST 7: Existing Google-linked Clerk identity (clerkId set, passwordEnabled: false)
  console.log("\nTEST 7: Existing Google-linked Clerk identity");
  {
    const UserModel = createMockUserStore([
      { _id: "m7", email: "g@pulse.chat", fullName: "G User", password: legacyHash, clerkId: "user_google_7" },
    ]);
    const clerkClient = createMockClerkClient({
      usersList: [
        {
          id: "user_google_7",
          passwordEnabled: false,
          emailAddresses: [{ emailAddress: "g@pulse.chat", verification: { status: "verified" } }],
        },
      ],
    });
    const res = createMockRes();
    await migrateLegacyLogin({ body: { email: "g@pulse.chat", password: "oldpass123" } }, res, {
      UserModel,
      clerkClient,
    });
    assert(res.statusCode === 200 && Boolean(res.body?.ticket), "Google-linked user migrated and issued ticket");
    assert(clerkClient._updatedUsers.length === 1 && clerkClient._updatedUsers[0].id === "user_google_7", "Updated existing linked Clerk user with password");
    assert(clerkClient._updatedUsers[0].params.skipPasswordChecks === true, "Used skipPasswordChecks: true on updateUser");
    assert(!("password" in UserModel._users[0]), "Legacy password removed after linking");
  }

  // TEST 8: Already-migrated Clerk account (passwordEnabled: true)
  console.log("\nTEST 8: Already-migrated Clerk account");
  {
    const UserModel = createMockUserStore([
      { _id: "m8", email: "done@pulse.chat", fullName: "Done", password: legacyHash, clerkId: "user_done_8" },
    ]);
    const clerkClient = createMockClerkClient({
      usersList: [
        {
          id: "user_done_8",
          passwordEnabled: true,
          emailAddresses: [{ emailAddress: "done@pulse.chat", verification: { status: "verified" } }],
        },
      ],
    });
    const res = createMockRes();
    await migrateLegacyLogin({ body: { email: "done@pulse.chat", password: "oldpass123" } }, res, {
      UserModel,
      clerkClient,
    });
    assert(res.statusCode === 401, "Already-migrated account does not issue migration ticket");
    assert(clerkClient._issuedTokens.length === 0, "No ticket issued for already-migrated account");
    assert(!("password" in UserModel._users[0]), "Cleaned up stale legacy hash");
  }

  // TEST 9: Unverified unrelated Clerk identity rejected
  console.log("\nTEST 9: Unverified unrelated Clerk identity rejection");
  {
    const UserModel = createMockUserStore([
      { _id: "m9", email: "victim@pulse.chat", fullName: "Victim", password: legacyHash, clerkId: null },
    ]);
    const clerkClient = createMockClerkClient({
      usersList: [
        {
          id: "user_unverified_attacker",
          externalId: null,
          passwordEnabled: false,
          emailAddresses: [{ emailAddress: "victim@pulse.chat", verification: { status: "unverified" } }],
        },
      ],
    });
    const res = createMockRes();
    await migrateLegacyLogin({ body: { email: "victim@pulse.chat", password: "oldpass123" } }, res, {
      UserModel,
      clerkClient,
    });
    assert(res.statusCode === 403, "Unverified unrelated Clerk account rejected with 403");
    assert(UserModel._users[0].clerkId === null, "MongoDB clerkId remained null");
    assert(clerkClient._updatedUsers.length === 0, "Never modified unrelated unverified Clerk user");
  }

  // TEST 10: Existing verified Clerk identity handling
  console.log("\nTEST 10: Existing verified Clerk identity linked safely");
  {
    const UserModel = createMockUserStore([
      { _id: "m10", email: "ver@pulse.chat", fullName: "Verified", password: legacyHash, clerkId: null },
    ]);
    const clerkClient = createMockClerkClient({
      usersList: [
        {
          id: "user_ver_10",
          passwordEnabled: false,
          emailAddresses: [{ emailAddress: "ver@pulse.chat", verification: { status: "verified" } }],
        },
      ],
    });
    const res = createMockRes();
    await migrateLegacyLogin({ body: { email: "ver@pulse.chat", password: "oldpass123" } }, res, {
      UserModel,
      clerkClient,
    });
    assert(res.statusCode === 200 && UserModel._users[0].clerkId === "user_ver_10", "Linked verified Clerk user and issued ticket");
  }

  // TEST 11: Duplicate / concurrent migration requests
  console.log("\nTEST 11: Concurrent migration requests");
  {
    const UserModel = createMockUserStore([
      { _id: "m11", email: "race@pulse.chat", fullName: "Race", password: legacyHash, clerkId: null, migratingAt: null },
    ]);
    const clerkClient = createMockClerkClient({
      onCreateUser: async (params) => {
        await new Promise((r) => setTimeout(r, 40));
        return { id: "user_race_11", ...params, passwordEnabled: true };
      },
    });
    const r1 = createMockRes();
    const r2 = createMockRes();
    await Promise.all([
      migrateLegacyLogin({ body: { email: "race@pulse.chat", password: "oldpass123" } }, r1, { UserModel, clerkClient }),
      migrateLegacyLogin({ body: { email: "race@pulse.chat", password: "oldpass123" } }, r2, { UserModel, clerkClient }),
    ]);
    const statuses = [r1.statusCode, r2.statusCode].sort();
    assert(statuses[0] === 200 && statuses[1] === 409, "Atomic lock allows one migration (200) and rejects concurrent second (409)");
  }

  // TEST 12 & 13: Clerk API failure & MongoDB persistence failure after Clerk creation (externalId recovery)
  console.log("\nTEST 12/13: Clerk API failure & MongoDB persistence failure recovery");
  {
    const UserModel = createMockUserStore([
      { _id: "m12", email: "fail@pulse.chat", fullName: "Fail User", password: legacyHash, clerkId: null, migratingAt: null },
    ]);
    const failingClerk = createMockClerkClient({
      onCreateUser: async () => { throw new Error("Clerk 503"); },
    });
    const resFail = createMockRes();
    await migrateLegacyLogin({ body: { email: "fail@pulse.chat", password: "oldpass123" } }, resFail, {
      UserModel,
      clerkClient: failingClerk,
    });
    assert(resFail.statusCode === 500, "Clerk API failure returns 500");
    assert(UserModel._users[0].migratingAt === null, "Lock released after Clerk API failure");
    assert(UserModel._users[0].password === legacyHash, "Legacy hash preserved on Clerk failure");

    // Simulate Clerk createUser succeeded, then MongoDB updateOne failed
    const usersInClerk = [];
    const clerkClientRecover = createMockClerkClient({ usersList: usersInClerk });
    const origUpdateOne = UserModel.updateOne;
    let failNextUpdate = true;
    UserModel.updateOne = async (filter, update) => {
      if (failNextUpdate && update.$set?.clerkId) {
        failNextUpdate = false;
        throw new Error("MongoDB transient error");
      }
      return origUpdateOne(filter, update);
    };
    const resDbFail = createMockRes();
    await migrateLegacyLogin({ body: { email: "fail@pulse.chat", password: "oldpass123" } }, resDbFail, {
      UserModel,
      clerkClient: clerkClientRecover,
    });
    assert(resDbFail.statusCode === 500, "MongoDB persistence failure returns 500");
    assert(UserModel._users[0].migratingAt === null, "Lock released in finally block");

    // Retry recovers using externalId without creating duplicate Clerk user
    const resRetry = createMockRes();
    await migrateLegacyLogin({ body: { email: "fail@pulse.chat", password: "oldpass123" } }, resRetry, {
      UserModel,
      clerkClient: clerkClientRecover,
    });
    assert(resRetry.statusCode === 200, "Retry succeeds after interrupted migration");
    assert(clerkClientRecover._createdUsers.length === 1, "No duplicate Clerk user created (recovered via externalId)");
    assert(UserModel._users[0].clerkId === clerkClientRecover._createdUsers[0].id, "MongoDB clerkId updated on retry");
  }

  // TEST 14: Ticket issuance failure
  console.log("\nTEST 14: Ticket issuance failure");
  {
    const UserModel = createMockUserStore([
      { _id: "m14", email: "tokfail@pulse.chat", fullName: "Tok Fail", password: legacyHash, clerkId: null, migratingAt: null },
    ]);
    const clerkClient = createMockClerkClient({
      onCreateSignInToken: async () => { throw new Error("Token API down"); },
    });
    const res = createMockRes();
    await migrateLegacyLogin({ body: { email: "tokfail@pulse.chat", password: "oldpass123" } }, res, {
      UserModel,
      clerkClient,
    });
    assert(res.statusCode === 500, "Ticket issuance failure returns 500");
    assert(Boolean(UserModel._users[0].clerkId), "Clerk ID already recorded in MongoDB (next normal Clerk login will work)");
    assert(!("password" in UserModel._users[0]), "Legacy hash removed");
  }

  // TEST 15: Schema select: false & checkAuth strips password
  console.log("\nTEST 15: Schema select: false & checkAuth strips hash");
  {
    assert(User.schema.path("password").options.select === false, "User schema sets password.select = false");
    assert(User.schema.path("migratingAt").options.select === false, "User schema sets migratingAt.select = false");
    const checkRes = createMockRes();
    checkAuth({ user: { _id: "u1", email: "a@b.c", password: "secret", migratingAt: new Date() } }, checkRes);
    assert(!("password" in checkRes.body) && !("migratingAt" in checkRes.body), "checkAuth strips password and migratingAt");
  }

  // TEST 17, 18, 19: Verify LoginPage source preserves Clerk-first login, Google OAuth, and never falls back on form_password_incorrect
  console.log("\nTEST 17/18/19: LoginPage Clerk-first fallback & Google OAuth verification");
  {
    const loginSrc = fs.readFileSync(
      path.resolve(__dirname, "../../frontend/src/pages/LoginPage.jsx"),
      "utf8"
    );
    assert(loginSrc.includes("signIn.create({\n        identifier: normalizedEmail,\n        password,"), "Normal Clerk password login attempted first");
    assert(loginSrc.includes('strategy: "oauth_google"'), "Google OAuth login preserved");
    assert(
      loginSrc.includes('clerkErrorCode === "form_identifier_not_found"') &&
        loginSrc.includes('clerkErrorCode === "strategy_for_user_invalid"'),
      "Only explicitly eligible Clerk codes trigger legacy migration fallback"
    );
    assert(!loginSrc.includes('clerkErrorCode === "form_password_incorrect"'), "Incorrect Clerk password never triggers bcrypt fallback");
    assert(loginSrc.includes('strategy: "ticket"'), "Frontend exchanges ticket via Clerk ticket strategy");

    // Rate limiter test
    const limiter = createMigrateRateLimiter({ maxAttempts: 2, windowMs: 60000 });
    let nextCount = 0;
    const rlRes = createMockRes();
    limiter({ ip: "1.2.3.4", body: { email: "a@b.c" } }, rlRes, () => nextCount++);
    limiter({ ip: "1.2.3.4", body: { email: "a@b.c" } }, rlRes, () => nextCount++);
    limiter({ ip: "1.2.3.4", body: { email: "a@b.c" } }, rlRes, () => nextCount++);
    assert(nextCount === 2 && rlRes.statusCode === 429, "Rate limiter blocks excessive migration attempts with 429");
  }

  // TEST 21: Lock ownership — Request A cannot release Request B's reclaimed lock; Request A can release its own lock
  console.log("\nTEST 21: Lock ownership (Request A cannot clear Request B's reclaimed lock)");
  {
    const UserModel = createMockUserStore([
      { _id: "m21", email: "lock@pulse.chat", fullName: "Lock User", password: legacyHash, clerkId: null, migratingAt: null, migrationLockToken: null },
    ]);
    let t = 1700000000000;
    let releaseRequestA = null;
    const reqAStarted = new Promise((resolve) => {
      releaseRequestA = resolve;
    });

    let reqANotified = false;
    const clerkClientA = createMockClerkClient({
      onCreateUser: async () => {
        // Signal that Request A holds lockToken_A, then hang until after Request B reclaims
        reqANotified = true;
        await reqAStarted;
        throw new Error("Request A stalled and failed");
      },
    });
    const clerkClientB = createMockClerkClient({
      onCreateUser: async (params) => {
        // Hold Request B mid-flight so we can verify Request A's finally does not clear Request B's lock
        await new Promise((r) => setTimeout(r, 30));
        return { id: "user_clerk_B", ...params, passwordEnabled: true };
      },
    });

    const resA = createMockRes();
    const promiseA = migrateLegacyLogin(
      { body: { email: "lock@pulse.chat", password: "oldpass123" } },
      resA,
      { UserModel, clerkClient: clerkClientA, now: () => t, generateLockToken: () => "token_A" }
    );

    // Wait until Request A enters Clerk call
    while (!reqANotified) await new Promise((r) => setTimeout(r, 5));
    assert(UserModel._users[0].migrationLockToken === "token_A", "Request A acquired token_A");

    // Advance past 30s stale window so Request B reclaims lock with token_B
    const resB = createMockRes();
    const promiseB = migrateLegacyLogin(
      { body: { email: "lock@pulse.chat", password: "oldpass123" } },
      resB,
      { UserModel, clerkClient: clerkClientB, now: () => t + 35_000, generateLockToken: () => "token_B" }
    );
    await new Promise((r) => setTimeout(r, 10));
    assert(UserModel._users[0].migrationLockToken === "token_B", "Request B reclaimed lock with token_B");

    // Now let Request A fail and run its finally block while Request B is still active
    releaseRequestA();
    await promiseA;
    assert(
      UserModel._users[0].migrationLockToken === "token_B" && UserModel._users[0].migratingAt !== null,
      "Request A finally block did NOT clear Request B's reclaimed lock"
    );

    await promiseB;
    assert(resB.statusCode === 200, "Request B completed migration cleanly");
    assert(UserModel._users[0].migrationLockToken === null && UserModel._users[0].migratingAt === null, "Request B cleared both lock fields on completion");
  }

  // TEST 22: Clerk identity conflict validation (conflicting externalId & already-claimed clerkId)
  console.log("\nTEST 22: Clerk identity conflict validation");
  {
    const UserModel = createMockUserStore([
      { _id: "m22_a", email: "conflict@pulse.chat", fullName: "User A", password: legacyHash, clerkId: null },
      { _id: "m22_other", email: "other@pulse.chat", fullName: "Other", clerkId: "user_claimed_elsewhere" },
    ]);

    // Conflicting externalId on Clerk user
    const clerkConflictExt = createMockClerkClient({
      usersList: [
        {
          id: "user_ext_conflict",
          externalId: "different_mongo_id",
          passwordEnabled: false,
          emailAddresses: [{ emailAddress: "conflict@pulse.chat", verification: { status: "verified" } }],
        },
      ],
    });
    const resExt = createMockRes();
    await migrateLegacyLogin({ body: { email: "conflict@pulse.chat", password: "oldpass123" } }, resExt, {
      UserModel,
      clerkClient: clerkConflictExt,
    });
    assert(resExt.statusCode === 409, "Clerk user with conflicting externalId is rejected with 409");
    assert(UserModel._users[0].clerkId === null, "Conflicting externalId did not link MongoDB user");

    // Clerk user already claimed by another MongoDB record
    const clerkClaimed = createMockClerkClient({
      usersList: [
        {
          id: "user_claimed_elsewhere",
          externalId: null,
          passwordEnabled: false,
          emailAddresses: [{ emailAddress: "conflict@pulse.chat", verification: { status: "verified" } }],
        },
      ],
    });
    const resClaimed = createMockRes();
    await migrateLegacyLogin({ body: { email: "conflict@pulse.chat", password: "oldpass123" } }, resClaimed, {
      UserModel,
      clerkClient: clerkClaimed,
    });
    assert(resClaimed.statusCode === 409, "Clerk user already linked to another MongoDB record is rejected with 409");
    assert(UserModel._users[0].clerkId === null, "Already-claimed Clerk ID did not overwrite MongoDB user");
  }

  // TEST 23: IP-wide rate limiting & expired entry cleanup without resetting active windows
  console.log("\nTEST 23: IP-wide rate limiting & expired Map entry cleanup");
  {
    let currentTime = 1700000000000;
    const limiter = createMigrateRateLimiter({
      windowMs: 60_000,
      maxAttempts: 10,
      ipMaxAttempts: 3,
      now: () => currentTime,
    });

    const statuses = [];
    for (const email of ["u1@a.com", "u2@a.com", "u3@a.com", "u4@a.com"]) {
      const r = createMockRes();
      let passedNext = false;
      limiter({ ip: "9.9.9.9", body: { email } }, r, () => { passedNext = true; });
      statuses.push(passedNext ? 200 : r.statusCode);
    }
    assert(
      statuses[0] === 200 && statuses[1] === 200 && statuses[2] === 200 && statuses[3] === 429,
      "IP-wide rate limit blocks 4th attempt across different emails from same IP"
    );

    // Add an active window for IP 8.8.8.8 at t + 30s, advance to t + 70s (9.9.9.9 expired, 8.8.8.8 still active)
    currentTime += 30_000;
    limiter({ ip: "8.8.8.8", body: { email: "active@a.com" } }, createMockRes(), () => {});
    currentTime += 40_000; // now = t0 + 70s: 9.9.9.9 (resetAt t0+60s) expired; 8.8.8.8 (resetAt t0+90s) active
    limiter._stores.pruneExpired(limiter._stores.ipAttempts, currentTime);
    limiter._stores.pruneExpired(limiter._stores.pairAttempts, currentTime);

    assert(!limiter._stores.ipAttempts.has("ip:9.9.9.9"), "Expired rate-limit entry pruned");
    assert(limiter._stores.ipAttempts.get("ip:8.8.8.8")?.count === 1, "Active rate-limit window preserved without reset");
  }

  console.log("\n=================================================");
  console.log(`TOTAL TESTS: ${passed + failed}`);
  console.log(`PASSED:      ${passed}`);
  console.log(`FAILED:      ${failed}`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Migration test suite error:", err);
  process.exit(1);
});
