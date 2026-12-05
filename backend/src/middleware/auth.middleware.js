import { getAuth, verifyToken } from "@clerk/express";
import { resolveOrCreateMongoUser } from "../lib/clerkUser.js";

/**
 * Express middleware that protects routes using Clerk verification.
 * Resolves the verified Clerk user to their corresponding MongoDB User document.
 * Never trusts client-supplied user IDs.
 */
export const protectRoute = async (req, res, next) => {
  try {
    let clerkUserId = null;

    // 1. Check if @clerk/express clerkMiddleware() populated auth
    const auth = getAuth(req);
    if (auth && auth.userId) {
      clerkUserId = auth.userId;
    }

    // 2. Fallback / direct token verification from Authorization header
    if (!clerkUserId && req.headers.authorization) {
      const authHeader = req.headers.authorization;
      if (authHeader.startsWith("Bearer ")) {
        const token = authHeader.slice(7).trim();
        try {
          const verified = await verifyToken(token, {
            secretKey: process.env.CLERK_SECRET_KEY,
            jwtKey: process.env.CLERK_JWT_KEY,
          });
          clerkUserId = verified?.sub || verified?.userId;
        } catch (tokenErr) {
          // Token invalid or expired
          return res.status(401).json({ message: "Unauthorized — invalid or expired token" });
        }
      }
    }

    // 3. Fallback to session cookie '__session'
    if (!clerkUserId && req.cookies && req.cookies.__session) {
      try {
        const verified = await verifyToken(req.cookies.__session, {
          secretKey: process.env.CLERK_SECRET_KEY,
          jwtKey: process.env.CLERK_JWT_KEY,
        });
        clerkUserId = verified?.sub || verified?.userId;
      } catch (cookieErr) {
        // Cookie invalid or expired
      }
    }

    if (!clerkUserId) {
      return res.status(401).json({ message: "Unauthorized — no token or invalid session" });
    }

    // 4. Resolve authenticated Clerk identity to MongoDB User
    const user = await resolveOrCreateMongoUser(clerkUserId);
    if (!user) {
      return res.status(401).json({ message: "User not found" });
    }

    req.user = user;
    req.clerkUserId = clerkUserId;
    next();
  } catch (error) {
    console.error("Error in protectRoute middleware:", error.message);
    res.status(500).json({ message: "Internal server error" });
  }
};
