import express from "express";
import { verifyToken, authorize } from "../middleware/auth.middleware.js";
import {
    verifyMetaWebhook,
    receiveMetaWebhook,
    processPendingMetaLeads,
    listMetaStaging
} from "../controllers/metaLeads.controller.js";

import {
    getSummary, listLeads, exportLeads, listAddedLeads, listQuestionColumns, listCampaignForms, listMetaForms, addForm, removeForm
} from "../controllers/metaPanel.controller.js";

const router = express.Router();

const auth = [verifyToken, authorize(["SuperAdmin", "Manager"])];

// Called by Meta (verified by verify token / HMAC signature, not JWT)
router.get("/webhook", verifyMetaWebhook);
router.post("/webhook", receiveMetaWebhook);

// Internal
router.post("/leads/process", ...auth, processPendingMetaLeads);
router.get("/leads/staging", ...auth, listMetaStaging);

// Meta Leads panel
const admin = [verifyToken, authorize(["SuperAdmin", "Marketing"])];
router.get("/panel/summary", ...admin, getSummary);
router.get("/panel/leads", ...admin, listLeads);
router.get("/panel/leads/export", ...admin, exportLeads);
router.get("/panel/added-leads", ...admin, listAddedLeads);
router.get("/panel/question-columns", ...admin, listQuestionColumns);
router.get("/panel/forms", ...admin, listCampaignForms);
router.get("/panel/meta-forms", ...admin, listMetaForms);
router.post("/panel/campaigns/:id/forms", ...admin, addForm);
router.delete("/panel/forms/:id", ...admin, removeForm);

export default router;
