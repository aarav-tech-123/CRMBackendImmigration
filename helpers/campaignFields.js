// Per-campaign lead fields: loading the definitions and checking answers.
import { sql } from "../config/db.js";
import { parseStandardLabels } from "./standardFields.js";

export const FIELD_TYPES = [
    "text", "long_text", "number", "date", "yes_no",
    "dropdown", "multi_select", "phone", "email"
];

export const parseOptions = (json) => {
    try {
        const list = JSON.parse(json || "[]");
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
};

const findOption = (options, value) =>
    options.find((o) => o.toLowerCase() === value.toLowerCase());

const YES = ["yes", "y", "true", "1"];
const NO = ["no", "n", "false", "0"];

/**
 * Checks one non-blank answer against its field.
 * Returns { value } (tidied, e.g. "y" -> "Yes") or { error }.
 */
export const checkAnswer = (field, raw) => {
    const value = String(raw).trim();
    const options = field.options || [];

    switch (field.field_type) {
        case "number":
            return /^-?\d+(\.\d+)?$/.test(value) ? { value } : { error: "must be a number" };
        case "date":
            return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
                ? { value } : { error: "must be a date (YYYY-MM-DD)" };
        case "yes_no":
            if (YES.includes(value.toLowerCase())) return { value: "Yes" };
            if (NO.includes(value.toLowerCase())) return { value: "No" };
            return { error: "must be Yes or No" };
        case "dropdown": {
            const match = findOption(options, value);
            return match ? { value: match } : { error: "is not one of the options" };
        }
        case "multi_select": {
            const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
            const matches = parts.map((p) => findOption(options, p));
            return matches.every(Boolean)
                ? { value: matches.join(", ") } : { error: "has a value that is not one of the options" };
        }
        case "phone":
            return /\d/.test(value) ? { value } : { error: "must be a phone number" };
        case "email":
            return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? { value } : { error: "must be an email address" };
        default:
            return { value };
    }
};

/** answers: { field_key: value }. Returns a list of problems, empty if all good. */
export const validateAnswers = (fields, answers) => {
    const problems = [];
    for (const field of fields) {
        const raw = answers[field.field_key];
        if (raw === undefined || raw === null || String(raw).trim() === "") {
            if (field.is_required) problems.push(`${field.label} is required`);
            continue;
        }
        const { error } = checkAnswer(field, raw);
        if (error) problems.push(`${field.label} ${error}`);
    }
    return problems;
};

/** [{question, answer}] -> { question: answer } */
export const answersByKey = (list) =>
    Object.fromEntries((list || []).map((r) => [r.question, r.answer]));

const loadCampaign = async (pool, column, type, value) => {
    try {
        const found = await pool.request().input("v", type, value).query(`
            SELECT C.campaign_id, C.name, C.code, C.is_active, C.standard_labels, CO.name AS country_name
            FROM Campaigns C JOIN Countries CO ON CO.country_id = C.country_id
            WHERE C.${column} = @v`);
        const campaign = found.recordset[0];
        if (!campaign) return null;

        const fields = await pool.request().input("id", sql.Int, campaign.campaign_id).query(`
            SELECT field_id, field_key, label, field_type, options, is_required
            FROM CampaignFields
            WHERE campaign_id = @id AND is_active = 1
            ORDER BY sort_order, field_id`);

        campaign.standard_labels = parseStandardLabels(campaign.standard_labels);
        campaign.fields = fields.recordset.map((f) => ({ ...f, options: parseOptions(f.options) }));
        return campaign;
    } catch (error) {
        // campaign_setup_schema.sql not run yet: behave as if no campaign is defined,
        // so creating, editing and importing leads keep working.
        if (/Invalid object name/i.test(error.message)) return null;
        throw error;
    }
};

export const loadCampaignByCode = (pool, code) =>
    code ? loadCampaign(pool, "code", sql.NVarChar(50), code) : Promise.resolve(null);

export const loadCampaignById = (pool, id) => loadCampaign(pool, "campaign_id", sql.Int, id);
