import crypto from "crypto";
import bcrypt from "bcryptjs";
import { createClerkClient } from "@clerk/express";
import User from "../models/user.model.js";
import cloudinary from "../lib/cloudinary.js";

const STALE_MIGRATION_MS = 30 * 1000;
const SIGN_IN_TICKET_TTL_SECONDS = 60;

let clerkClientInstance = null;

function getClerkClient() {
  if (!clerkClientInstance) {
    clerkClientInstance = createClerkClient({
      secretKey: process.env.CLERK_SECRET_KEY,
    });
  }
  return clerkClientInstance;
}

function splitFullName(fullName = "") {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] || "Pulse",
    lastName: parts.slice(1).join(" ") || "",
  };
}

function isClerkEmailVerified(clerkUser, normalizedEmail) {
  const emailList = clerkUser?.emailAddresses || [];
  const matched = emailList.find(
    (e) => (e.emailAddress || "").toLowerCase().trim() === normalizedEmail
  );
  return matched?.verification?.status === "verified";
}

/**
 * Returns authenticated user profile resolved from Clerk identity.
 * Explicitly excludes legacy password and migration fields.
 */
export const checkAuth = (req, res) => {
  try {
    const userObj =
      typeof req.user?.toObject === "function"
        ? req.user.toObject()
        : { ...req.user };
    delete userObj.password;
    delete userObj.migratingAt;
    delete userObj.migrationLockToken;
    res.status(200).json(userObj);
  } catch (error) {
    console.error("Error in checkAuth controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * Update authenticated user's profile picture via Cloudinary.
 */
export const updateProfile = async (req, res) => {
  try {
    const { profilePic } = req.body;

    if (!profilePic) {
      return res.status(400).json({ message: "Profile picture is required" });
    }

    const uploadResponse = await cloudinary.uploader.upload(profilePic);

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { profilePic: uploadResponse.secure_url },
      { new: true }
    ).select("-password -migratingAt -migrationLockToken");

    res.status(200).json(updatedUser);
  } catch (error) {
    console.error("Error in updateProfile controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * Logout handler (session termination is managed by Clerk client SDK).
 */
export const logout = (req, res) => {
  try {
    res.status(200).json({ message: "Logged out successfully" });
  } catch (error) {
    console.error("Error in logout controller:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * Gradual bcrypt-to-Clerk migration endpoint.
 * Verifies legacy bcrypt password, provisions or securely links Clerk user,
 * removes legacy password hash from MongoDB, and issues a short-lived
 * single-use Clerk sign-in ticket.
 */
export const migrateLegacyLogin = async (req, res, deps = {}) => {
  const {
    UserModel = User,
    bcryptLib = bcrypt,
    clerkClient = getClerkClient(),
    now = () => Date.now(),
    generateLockToken = () => crypto.randomUUID(),
  } = deps;

  let lockOwnerId = null;
  let lockToken = null;

  try {
    const rawEmail = req.body?.email;
    const password = req.body?.password;

    const normalizedEmail =
      typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";

    if (!normalizedEmail || typeof password !== "string" || !password) {
      return res.status(400).json({ message: "Email and password are required" });
    }

    // Explicitly select legacy password hash (schema sets select: false)
    const user = await UserModel.findOne({ email: normalizedEmail }).select(
      "+password +migratingAt +migrationLockToken"
    );

    if (!user || !user.password) {
      return res.status(401).json({ message: "Invalid email or password" });
    }

    const isPasswordValid = await bcryptLib.compare(password, user.password);
    if (!isPasswordValid) {
      return res.status(401).json({ message: "Invalid email or password" });
    }

    // Acquire atomic migration lock with unique per-attempt lockToken
    const currentMs = now();
    const staleCutoff = new Date(currentMs - STALE_MIGRATION_MS);
    const attemptLockToken = generateLockToken();

    const lockedUser = await UserModel.findOneAndUpdate(
      {
        _id: user._id,
        $or: [
          { migratingAt: null },
          { migratingAt: { $exists: false } },
          { migratingAt: { $lt: staleCutoff } },
        ],
      },
      {
        $set: {
          migratingAt: new Date(currentMs),
          migrationLockToken: attemptLockToken,
        },
      },
      { new: true }
    ).select("+password +migrationLockToken");

    if (!lockedUser) {
      return res.status(409).json({
        message: "Account migration is already in progress. Please try again.",
      });
    }

    lockOwnerId = lockedUser._id;
    lockToken = attemptLockToken;
    let clerkUserId = lockedUser.clerkId || null;

    if (clerkUserId) {
      // User already has a linked Clerk ID (e.g., via Google OAuth)
      const existingClerkUser = await clerkClient.users.getUser(clerkUserId);
      if (!existingClerkUser) {
        return res.status(500).json({ message: "Unable to verify linked account" });
      }

      if (existingClerkUser.passwordEnabled) {
        // Account is already migrated to Clerk with a password; clean up any leftover hash
        await UserModel.updateOne(
          { _id: lockedUser._id, migrationLockToken: lockToken },
          {
            $unset: { password: "" },
            $set: { migratingAt: null, migrationLockToken: null },
          }
        );
        lockOwnerId = null;
        lockToken = null;
        return res.status(401).json({ message: "Invalid email or password" });
      }

      // Google-linked Clerk identity without a password: attach verified password
      await clerkClient.users.updateUser(clerkUserId, {
        password,
        skipPasswordChecks: true,
      });

      await UserModel.updateOne(
        { _id: lockedUser._id, migrationLockToken: lockToken },
        {
          $unset: { password: "" },
          $set: { migratingAt: null, migrationLockToken: null },
        }
      );
      lockOwnerId = null;
      lockToken = null;
    } else {
      // Unlinked legacy user: check Clerk for existing identity by normalized email
      const listRes = await clerkClient.users.getUserList({
        emailAddress: [normalizedEmail],
      });
      const matches = Array.isArray(listRes) ? listRes : listRes?.data || [];

      if (matches.length > 1) {
        return res.status(409).json({
          message: "Multiple accounts found. Please contact support.",
        });
      }

      if (matches.length === 1) {
        const candidate = matches[0];
        const mongoIdStr = lockedUser._id.toString();
        const hasConflictingExternalId = Boolean(
          candidate.externalId && candidate.externalId !== mongoIdStr
        );

        if (hasConflictingExternalId) {
          return res.status(409).json({
            message:
              "Account cannot be linked automatically. Please contact support.",
          });
        }

        const existingMongoOwner = await UserModel.findOne({
          clerkId: candidate.id,
        });
        if (
          existingMongoOwner &&
          existingMongoOwner._id.toString() !== mongoIdStr
        ) {
          return res.status(409).json({
            message:
              "Account cannot be linked automatically. Please contact support.",
          });
        }

        const matchesExternalId = candidate.externalId === mongoIdStr;
        const emailVerifiedInClerk = isClerkEmailVerified(
          candidate,
          normalizedEmail
        );

        if (!matchesExternalId && !emailVerifiedInClerk) {
          return res.status(403).json({
            message:
              "An unverified account already exists with this email and cannot be linked automatically.",
          });
        }

        clerkUserId = candidate.id;

        if (!candidate.passwordEnabled) {
          await clerkClient.users.updateUser(clerkUserId, {
            password,
            skipPasswordChecks: true,
          });
        }
      } else {
        // Create new Clerk identity importing the existing bcrypt digest
        const { firstName, lastName } = splitFullName(lockedUser.fullName);
        const createdClerkUser = await clerkClient.users.createUser({
          emailAddress: [normalizedEmail],
          emailAddressIdentificationStatus: ["reserved"],
          firstName,
          lastName,
          externalId: lockedUser._id.toString(),
          passwordDigest: lockedUser.password,
          passwordHasher: "bcrypt",
          skipPasswordChecks: true,
        });
        clerkUserId = createdClerkUser.id;
      }

      // Durably record clerkId and remove legacy password hash (only if still holding lockToken)
      try {
        await UserModel.updateOne(
          { _id: lockedUser._id, migrationLockToken: lockToken },
          {
            $set: {
              clerkId: clerkUserId,
              migratingAt: null,
              migrationLockToken: null,
            },
            $unset: { password: "" },
          }
        );
      } catch (persistErr) {
        if (persistErr?.code === 11000) {
          return res.status(409).json({
            message:
              "Account cannot be linked automatically. Please contact support.",
          });
        }
        throw persistErr;
      }
      lockOwnerId = null;
      lockToken = null;
    }

    // Issue short-lived, single-use Clerk sign-in ticket without bypassing MFA
    const signInToken = await clerkClient.signInTokens.createSignInToken({
      userId: clerkUserId,
      expiresInSeconds: SIGN_IN_TICKET_TTL_SECONDS,
      secondFactorVerification: "stale",
    });

    return res.status(200).json({ ticket: signInToken.token });
  } catch (error) {
    console.error("Error in migrateLegacyLogin controller:", error.message);
    return res.status(500).json({ message: "Authentication migration failed" });
  } finally {
    if (lockOwnerId && lockToken) {
      try {
        await UserModel.updateOne(
          { _id: lockOwnerId, migrationLockToken: lockToken },
          { $set: { migratingAt: null, migrationLockToken: null } }
        );
      } catch (releaseErr) {
        console.error("Failed to release migration lock:", releaseErr.message);
      }
    }
  }
};
