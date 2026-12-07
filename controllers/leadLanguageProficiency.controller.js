import { sql, poolPromise } from "../config/db.js";
import { createActivityLog } from "../helpers/activityLogs.js";

const ENGLISH_TESTS = ["CELPIP", "IELTS General", "PTE Core"];

const toBit = (v) => (v === null || v === undefined || v === "" ? null : v === true || v === 1 || v === "true" || v === "Yes" ? 1 : 0);
const toScore = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

/**
 * Both tables are one-row-per-lead, so a single factory builds the
 * create / get-by-lead / update handlers for each of them.
 * Each field: { name, type, parse, validate? } — `validate` returns an error string.
 */
function buildHandlers({ table, idColumn, entityType, label, fields }) {
    const columns = fields.map((f) => f.name);

    const parseBody = (body, existing) => {
        const values = {};
        for (const f of fields) {
            values[f.name] = body[f.name] === undefined
                ? (existing ? existing[f.name] : null)
                : f.parse(body[f.name]);
            const err = f.validate?.(values[f.name]);
            if (err) return { error: err };
        }
        return { values };
    };

    const bind = (request, values) => {
        for (const f of fields) request.input(f.name, f.type, values[f.name]);
        return request;
    };

    const ip = (req) => req.ip || req.headers["x-forwarded-for"] || null;

    const create = async (req, res, next) => {
        try {
            const { lead_id } = req.body;
            const userId = req.user?.user_id || req.user?.id || null;
            if (!lead_id) return res.status(400).json({ success: false, message: "lead_id is required" });

            const { values, error } = parseBody(req.body, null);
            if (error) return res.status(400).json({ success: false, message: error });

            const pool = await poolPromise;
            const lead = await pool.request().input("lead_id", sql.Int, lead_id)
                .query(`SELECT lead_id FROM Leads WHERE lead_id = @lead_id`);
            if (lead.recordset.length === 0)
                return res.status(404).json({ success: false, message: "Lead not found" });

            const existing = await pool.request().input("lead_id", sql.Int, lead_id)
                .query(`SELECT ${idColumn} FROM ${table} WHERE lead_id = @lead_id`);
            if (existing.recordset.length > 0)
                return res.status(409).json({ success: false, message: `${label} already exists for this lead; update it instead` });

            const transaction = new sql.Transaction(pool);
            try {
                await transaction.begin();
                const request = bind(new sql.Request(transaction).input("lead_id", sql.Int, lead_id), values);
                const result = await request.query(`
                    INSERT INTO ${table} (lead_id, ${columns.join(", ")}, created_at, updated_at)
                    OUTPUT INSERTED.*
                    VALUES (@lead_id, ${columns.map((c) => "@" + c).join(", ")}, GETDATE(), GETDATE())
                `);
                const row = result.recordset[0];
                await createActivityLog({
                    transaction, leadId: lead_id, caseId: null, userId,
                    activityType: "CREATE", entityType: entityType, entityId: row[idColumn],
                    oldValue: null, newValue: JSON.stringify(row),
                    description: `${label} created (ID: ${row[idColumn]})`,
                    ipAddress: ip(req), userAgent: req.get("user-agent") || null,
                });
                await transaction.commit();
                return res.status(201).json({ success: true, message: `${label} created successfully`, data: row });
            } catch (e) {
                await transaction.rollback();
                throw e;
            }
        } catch (e) { next(e); }
    };

    const getByLeadId = async (req, res, next) => {
        try {
            const { lead_id } = req.params;
            if (!lead_id || isNaN(lead_id))
                return res.status(400).json({ success: false, message: "Valid lead_id is required" });
            const pool = await poolPromise;
            const result = await pool.request().input("lead_id", sql.Int, Number(lead_id))
                .query(`SELECT * FROM ${table} WHERE lead_id = @lead_id`);
            return res.status(200).json({ success: true, count: result.recordset.length, data: result.recordset });
        } catch (e) { next(e); }
    };

    const update = async (req, res, next) => {
        try {
            const { id } = req.params;
            if (!id || isNaN(id))
                return res.status(400).json({ success: false, message: `Valid ${idColumn} is required` });
            const userId = req.user?.user_id || req.user?.id || null;

            const pool = await poolPromise;
            const found = await pool.request().input("id", sql.Int, Number(id))
                .query(`SELECT * FROM ${table} WHERE ${idColumn} = @id`);
            if (found.recordset.length === 0)
                return res.status(404).json({ success: false, message: `${label} not found` });
            const old = found.recordset[0];

            const { values, error } = parseBody(req.body, old);
            if (error) return res.status(400).json({ success: false, message: error });

            const transaction = new sql.Transaction(pool);
            try {
                await transaction.begin();
                const request = bind(new sql.Request(transaction).input("id", sql.Int, Number(id)), values);
                const result = await request.query(`
                    UPDATE ${table}
                    SET ${columns.map((c) => `${c} = @${c}`).join(", ")}, updated_at = GETDATE()
                    OUTPUT INSERTED.*
                    WHERE ${idColumn} = @id
                `);
                const row = result.recordset[0];
                await createActivityLog({
                    transaction, leadId: old.lead_id, caseId: null, userId,
                    activityType: "UPDATE", entityType: entityType, entityId: Number(id),
                    oldValue: JSON.stringify(old), newValue: JSON.stringify(row),
                    description: `${label} updated (ID: ${id})`,
                    ipAddress: ip(req), userAgent: req.get("user-agent") || null,
                });
                await transaction.commit();
                return res.status(200).json({ success: true, message: `${label} updated successfully`, data: row });
            } catch (e) {
                await transaction.rollback();
                throw e;
            }
        } catch (e) { next(e); }
    };

    return { create, getByLeadId, update };
}

const scoreField = (name) => ({
    name,
    type: sql.Decimal(4, 1),
    parse: toScore,
    validate: (v) => (v !== null && (Number.isNaN(v) || v < 0 || v > 90) ? `${name} must be a number between 0 and 90` : null),
});

const english = buildHandlers({
    table: "LeadEnglishProficiency",
    idColumn: "english_proficiency_id",
    entityType: "LEAD_ENGLISH_PROFICIENCY",
    label: "English language proficiency",
    fields: [
        { name: "test_taken", type: sql.Bit, parse: toBit },
        {
            name: "test_name", type: sql.NVarChar(50),
            parse: (v) => (v === "" || v === null ? null : String(v)),
            validate: (v) => (v !== null && !ENGLISH_TESTS.includes(v) ? `test_name must be one of: ${ENGLISH_TESTS.join(", ")}` : null),
        },
        scoreField("listening_score"),
        scoreField("reading_score"),
        scoreField("writing_score"),
        scoreField("speaking_score"),
    ],
});

const french = buildHandlers({
    table: "LeadFrenchProficiency",
    idColumn: "french_proficiency_id",
    entityType: "LEAD_FRENCH_PROFICIENCY",
    label: "French language proficiency",
    fields: [
        { name: "speaks_french", type: sql.Bit, parse: toBit },
        // Only meaningful when the lead speaks French; stored as NULL otherwise
        { name: "test_taken", type: sql.Bit, parse: toBit },
    ],
});

export const createLeadEnglishProficiency = english.create;
export const getLeadEnglishProficiencyByLeadId = english.getByLeadId;
export const updateLeadEnglishProficiency = english.update;
export const createLeadFrenchProficiency = french.create;
export const getLeadFrenchProficiencyByLeadId = french.getByLeadId;
export const updateLeadFrenchProficiency = french.update;
