import express from "express";
import { verifyToken, authorize } from "../middleware/auth.middleware.js";
import {
  getSetup, createCountry, updateCountry, createCampaign, updateCampaign,
  createField, updateField, deleteField,
} from "../controllers/campaignSetup.controller.js";

const router = express.Router();
// Marketing manages campaigns and fields from the Meta Leads panel
const admin = [verifyToken, authorize(["SuperAdmin", "Marketing"])];

router.get("/", verifyToken, authorize(["Manager", "Agent", "SuperAdmin", "Marketing"]), getSetup);
router.post("/countries", admin, createCountry);
router.patch("/countries/:id", admin, updateCountry);
router.post("/campaigns", admin, createCampaign);
router.patch("/campaigns/:id", admin, updateCampaign);
router.post("/campaigns/:id/fields", admin, createField);
router.patch("/fields/:id", admin, updateField);
router.delete("/fields/:id", admin, deleteField);

export default router;
