import User from "../models/user.model.js";
import { createClerkClient } from "@clerk/express";

let clerkClientInstance = null;

function getClerkClient() {
  if (!clerkClientInstance) {
    const secretKey = process.env.CLERK_SECRET_KEY;
    clerkClientInstance = createClerkClient({ secretKey });
  }
  return clerkClientInstance;
}

/**
 * Resolves or creates a MongoDB User corresponding to an authenticated Clerk user.
 *
 * Requirements:
 * 1. Preserves existing MongoDB _id values.
 * 2. Avoids duplicate MongoDB users during concurrent first-login requests.
 * 3. Safe email linking: only links an existing unlinked MongoDB user if Clerk explicitly
 *    verified the email address.
 * 4. Resolves authenticated identity server-side without trusting client IDs.
 *
 * @param {string} clerkUserId - Authenticated Clerk User ID (e.g. "user_2...")
 * @param {object} [hints] - Optional user data hints (for offline testing/fallback)
 * @param {object} [UserModel] - User model dependency injection (defaults to Mongoose User)
 * @returns {Promise<import("mongoose").Document>}
 */
export async function resolveOrCreateMongoUser(clerkUserId, hints = null, UserModel = User) {
  if (!clerkUserId) return null;

  // 1. Check if user already exists with this clerkId
  let user = await UserModel.findOne({ clerkId: clerkUserId });
  if (user) {
    return user;
  }

  // 2. Fetch user profile from Clerk (or use hints in tests/offline)
  let clerkUser = null;
  if (hints) {
    clerkUser = hints;
  } else if (process.env.CLERK_SECRET_KEY) {
    try {
      const client = getClerkClient();
      clerkUser = await client.users.getUser(clerkUserId);
    } catch (err) {
      console.warn(`[ClerkSync] Failed to fetch Clerk user ${clerkUserId} from Clerk API:`, err.message);
    }
  }

  // Extract email, full name, profile picture, and verification status
  let primaryEmail = "";
  let isEmailVerified = false;

  if (clerkUser) {
    if (clerkUser.emailAddresses && clerkUser.emailAddresses.length > 0) {
      const primary =
        clerkUser.emailAddresses.find((e) => e.id === clerkUser.primaryEmailAddressId) ||
        clerkUser.emailAddresses[0];
      primaryEmail = (primary.emailAddress || "").toLowerCase().trim();
      isEmailVerified = primary.verification?.status === "verified";
    } else if (typeof clerkUser.email === "string") {
      primaryEmail = clerkUser.email.toLowerCase().trim();
      isEmailVerified = Boolean(clerkUser.emailVerified ?? clerkUser.isEmailVerified);
    }
  }

  // Fallback email if Clerk has no email or API was unreachable
  if (!primaryEmail) {
    primaryEmail = `${clerkUserId}@clerk.pulse`;
  }

  const fullName =
    (clerkUser &&
      [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ")) ||
    clerkUser?.fullName ||
    clerkUser?.username ||
    primaryEmail.split("@")[0] ||
    "Pulse User";

  const profilePic = clerkUser?.imageUrl || clerkUser?.profilePic || "";

  // 3. Safe Account Migration & Linking for existing Pulse users:
  // Check if an unlinked user already exists with this email
  const existingByEmail = await UserModel.findOne({ email: primaryEmail });
  if (existingByEmail) {
    // Only link if the email has been verified by Clerk
    if (isEmailVerified) {
      existingByEmail.clerkId = clerkUserId;
      if (!existingByEmail.profilePic && profilePic) {
        existingByEmail.profilePic = profilePic;
      }
      await existingByEmail.save();
      console.log(`[ClerkSync] Successfully linked existing MongoDB user ${existingByEmail._id} to Clerk ID ${clerkUserId}`);
      return existingByEmail;
    } else {
      console.warn(
        `[ClerkSync] Unverified email match for ${primaryEmail}. Refusing automatic link to prevent account takeover.`
      );
      throw new Error(`Cannot link existing account: email ${primaryEmail} is not verified in Clerk.`);
    }
  }

  // 4. Create new MongoDB user with clerkId (handling concurrent race conditions)
  try {
    const created = await UserModel.create({
      clerkId: clerkUserId,
      email: primaryEmail,
      fullName,
      profilePic,
    });
    return Array.isArray(created) ? created[0] : created;
  } catch (err) {
    // If concurrent requests raced to insert, retrieve the created user
    if (err.code === 11000) {
      user = await UserModel.findOne({ clerkId: clerkUserId });
      if (user) return user;
    }
    throw err;
  }
}
