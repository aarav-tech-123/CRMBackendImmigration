import express from "express";
import { verifyToken, authorize } from "../middleware/auth.middleware.js";
import { uploadCaseDocument } from "../middleware/upload.middleware.js";
import { getLeadDocuments, uploadLeadDocument, deleteLeadDocument } from "../controllers/leadDocument.controller.js";

const router = express.Router();
const ROLES = ["Manager", "Agent", "SuperAdmin"];

// multer reports bad file types / sizes through a callback; return them as JSON.
const handleUpload = (req, res, next) => {
  uploadCaseDocument.single("file")(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, message: err.message || "File upload failed." });
    next();
  });
};

router.get("/:leadId", verifyToken, authorize(ROLES), getLeadDocuments);
router.post("/:leadId", verifyToken, authorize(ROLES), handleUpload, uploadLeadDocument);
router.delete("/:leadId/:documentId", verifyToken, authorize(ROLES), deleteLeadDocument);

export default router;
