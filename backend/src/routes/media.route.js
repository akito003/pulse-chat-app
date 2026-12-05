import express from "express";
import { protectRoute } from "../middleware/auth.middleware.js";
import { createUploadSignature } from "../controllers/media.controller.js";

const router = express.Router();

router.post("/signature", protectRoute, createUploadSignature);

export default router;
