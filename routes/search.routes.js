import express from "express";
import { verifyToken, authorize } from "../middleware/auth.middleware.js";
import { universalSearch } from "../controllers/search.controller.js";

const router = express.Router();

router.get("/", verifyToken, authorize(["SuperAdmin", "Manager", "Agent"]), universalSearch);

export default router;
