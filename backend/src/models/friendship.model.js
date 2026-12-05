import mongoose from "mongoose";

export const FRIENDSHIP_STATUSES = ["pending", "accepted", "rejected", "removed"];

const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;

/**
 * Validates that a value represents a valid 24-character MongoDB ObjectId.
 */
export function isValidObjectId(id) {
  if (id === null || id === undefined) return false;
  const str = typeof id === "string" ? id : id.toString?.();
  if (typeof str !== "string" || !OBJECT_ID_REGEX.test(str)) return false;
  return mongoose.Types.ObjectId.isValid(str);
}

/**
 * Computes a canonical, order-independent pair key for two distinct user IDs.
 * Returns null if either ID is invalid or if both refer to the same user.
 */
export function buildPairKey(userIdA, userIdB) {
  const a = userIdA?.toString?.();
  const b = userIdB?.toString?.();
  if (!isValidObjectId(a) || !isValidObjectId(b)) return null;
  if (a === b) return null;
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

const friendshipSchema = new mongoose.Schema(
  {
    requester: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    pairKey: {
      type: String,
      required: true,
      unique: true,
    },
    status: {
      type: String,
      enum: FRIENDSHIP_STATUSES,
      default: "pending",
      required: true,
    },
    respondedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

friendshipSchema.index({ recipient: 1, status: 1, createdAt: -1 });
friendshipSchema.index({ requester: 1, status: 1, createdAt: -1 });

friendshipSchema.pre("validate", async function () {
  const reqStr = this.requester?.toString?.();
  const recStr = this.recipient?.toString?.();

  if (!isValidObjectId(reqStr) || !isValidObjectId(recStr)) {
    throw new Error("Valid requester and recipient user IDs are required");
  }

  if (reqStr === recStr) {
    throw new Error("Self-friendship is not allowed");
  }

  const canonical = buildPairKey(reqStr, recStr);
  if (this.pairKey && this.pairKey !== canonical) {
    throw new Error("pairKey must match canonical ordering of requester and recipient");
  }
  this.pairKey = canonical;
});

const Friendship = mongoose.model("Friendship", friendshipSchema);

export default Friendship;
