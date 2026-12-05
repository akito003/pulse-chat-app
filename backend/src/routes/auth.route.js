import express from "express";
import {
  logout,
  updateProfile,
  checkAuth,
  migrateLegacyLogin,
} from "../controllers/auth.controller.js";
import { protectRoute } from "../middleware/auth.middleware.js";
import { createMigrateRateLimiter } from "../middleware/rateLimit.middleware.js";

const router = express.Router();
const migrateRateLimiter = createMigrateRateLimiter();

router.get("/check", protectRoute, checkAuth);
router.put("/update-profile", protectRoute, updateProfile);
router.post("/logout", protectRoute, logout);
router.post("/migrate-login", migrateRateLimiter, migrateLegacyLogin);

export default router;
