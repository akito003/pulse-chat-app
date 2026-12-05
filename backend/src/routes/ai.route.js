import express from "express";
import { protectRoute } from "../middleware/auth.middleware.js";
import {
  chatWithAi,
  getAiHistory,
  clearAiHistory,
  getAiStatus,
} from "../controllers/ai.controller.js";

const router = express.Router();

router.post("/chat", protectRoute, chatWithAi);
router.get("/history", protectRoute, getAiHistory);
router.delete("/history", protectRoute, clearAiHistory);
router.get("/status", protectRoute, getAiStatus);

export default router;
