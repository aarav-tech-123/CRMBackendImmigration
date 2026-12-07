import express from "express"
import { verifyToken, authorize } from "../middleware/auth.middleware.js"
import {
    createLeadEnglishProficiency, getLeadEnglishProficiencyByLeadId, updateLeadEnglishProficiency,
    createLeadFrenchProficiency, getLeadFrenchProficiencyByLeadId, updateLeadFrenchProficiency,
} from "../controllers/leadLanguageProficiency.controller.js"

const roles = authorize(["Manager", "Agent", "SuperAdmin"])

export const englishRouter = express.Router()
englishRouter.post("/", verifyToken, roles, createLeadEnglishProficiency)
englishRouter.get("/lead/:lead_id", verifyToken, roles, getLeadEnglishProficiencyByLeadId)
englishRouter.put("/:id", verifyToken, roles, updateLeadEnglishProficiency)

export const frenchRouter = express.Router()
frenchRouter.post("/", verifyToken, roles, createLeadFrenchProficiency)
frenchRouter.get("/lead/:lead_id", verifyToken, roles, getLeadFrenchProficiencyByLeadId)
frenchRouter.put("/:id", verifyToken, roles, updateLeadFrenchProficiency)
