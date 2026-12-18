// Meta Leads panel: totals, lead table, and which Meta forms feed which campaign.
import { sql, poolPromise } from "../config/db.js";
import { parsePositiveInt } from "../helpers/parsers.js";
import { normalizeRebuttalKey } from "../helpers/leadCampaigns.js";
import { fetchPageForms, releaseHeldLeads } from "./metaLeads.controller.js";

const bad = (res, message, status = 400) => res.status(status).json({ success: false, message });

const handle = (name, fn) => async (req, res) => {
    try {
        await fn(req, res, await poolPromise);
    } catch (error) {
        if (/Invalid object name/i.test(error.message)) {
            return bad(res, "Meta panel tables are missing: run database/meta_panel_schema.sql", 503);
        }
        console.error(`[metaPanel.${name}]`, error.response?.data || error);
        return bad(res, "Something went wrong", 500);
    }
};

/** Minutes the user's clock is ahead of UTC (browser's -getTimezoneOffset()), so "today" is their today. */
const tzMinutes = (req) => {
    const n = Number.parseInt(req.query.tz, 10);
    return Number.isInteger(n) && Math.abs(n) <= 840 ? n : 0;
};

const STATUS_FILTERS = ["Inserted", "Duplicate", "Error", "Unmapped", "Pending"];

// One row per webhook lead, with the form's campaign (from the lead if it was imported).
const FORM_ID = "JSON_VALUE(s.raw_json, '$.form_id')";

export const getSummary = handle("getSummary", async (req, res, pool) => {
    const tz = tzMinutes(req);
    const r = await pool.request().input("tz", sql.Int, tz).query(`
        DECLARE @today DATE = CAST(DATEADD(MINUTE, @tz, SYSUTCDATETIME()) AS DATE);
        SELECT
          COUNT(*) AS received,
          SUM(CASE WHEN import_status = 'Inserted'  THEN 1 ELSE 0 END) AS new_leads,
          SUM(CASE WHEN import_status = 'Duplicate' THEN 1 ELSE 0 END) AS duplicates,
          SUM(CASE WHEN import_status = 'Error'     THEN 1 ELSE 0 END) AS errors,
          SUM(CASE WHEN import_status = 'Unmapped'  THEN 1 ELSE 0 END) AS unmapped,
          SUM(CASE WHEN CAST(DATEADD(MINUTE, @tz, received_at) AS DATE) = @today THEN 1 ELSE 0 END) AS received_today,
          SUM(CASE WHEN import_status = 'Inserted' AND CAST(DATEADD(MINUTE, @tz, received_at) AS DATE) = @today THEN 1 ELSE 0 END) AS new_today
        FROM dbo.Meta_Leads_Staging`);
    const all = await pool.request().query("SELECT COUNT(*) AS n FROM dbo.Leads WHERE meta_lead_id IS NOT NULL");

    // SQL Server stores received_at in the server's clock (UTC on Azure); treat it as UTC above.
    const row = r.recordset[0];
    const num = (v) => Number(v || 0);
    return res.json({
        success: true,
        data: {
            received: num(row.received), new_leads: num(row.new_leads), duplicates: num(row.duplicates),
            errors: num(row.errors), unmapped: num(row.unmapped),
            received_today: num(row.received_today), new_today: num(row.new_today),
            meta_leads_in_crm: all.recordset[0].n
        }
    });
});

/** A YYYY-MM-DD query value that is a real calendar day, else null. */
const isoDay = (value) => {
    const v = String(value || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const d = new Date(`${v}T00:00:00Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
};

/**
 * The table's filters (status, campaign, today, date range, assignment, search) as a FROM clause
 * plus a request that has them bound. date_from / date_to are the user's own calendar days
 * (the `tz` offset moves received_at into their day), both ends included.
 */
const filteredLeads = (req, pool) => {
    const status = STATUS_FILTERS.includes(req.query.status) ? req.query.status : null;
    const search = String(req.query.search || "").trim().slice(0, 100) || null;
    const assigned = String(req.query.assigned || "");

    const request = pool.request()
        .input("tz", sql.Int, tzMinutes(req))
        .input("status", sql.VarChar(12), status)
        .input("campaign", sql.Int, parsePositiveInt(req.query.campaign_id))
        .input("search", sql.NVarChar(100), search ? `%${search}%` : null)
        .input("today", sql.Bit, req.query.today === "1")
        .input("date_from", sql.VarChar(10), isoDay(req.query.date_from))
        .input("date_to", sql.VarChar(10), isoDay(req.query.date_to))
        // assignment filters look at new leads only (a duplicate row points at someone else's existing lead)
        .input("only_unassigned", sql.Bit, assigned === "unassigned")
        .input("assigned_to", sql.Int, /^\d+$/.test(assigned) ? Number(assigned) : null);

    const from = `
        FROM dbo.Meta_Leads_Staging s
        LEFT JOIN dbo.Leads l ON l.lead_id = s.lead_id
        LEFT JOIN dbo.Users au ON au.id = l.assigned_to
        LEFT JOIN dbo.Meta_Form_Mappings m ON m.form_id = ${FORM_ID}
        LEFT JOIN dbo.Campaigns c ON c.campaign_id = m.campaign_id
        WHERE (@status IS NULL OR s.import_status = @status)
          AND (@campaign IS NULL OR m.campaign_id = @campaign)
          AND (@today = 0 OR CAST(DATEADD(MINUTE, @tz, s.received_at) AS DATE)
                           = CAST(DATEADD(MINUTE, @tz, SYSUTCDATETIME()) AS DATE))
          AND (@date_from IS NULL OR CAST(DATEADD(MINUTE, @tz, s.received_at) AS DATE) >= CAST(@date_from AS DATE))
          AND (@date_to IS NULL OR CAST(DATEADD(MINUTE, @tz, s.received_at) AS DATE) <= CAST(@date_to AS DATE))
          AND (@only_unassigned = 0 OR (s.import_status = 'Inserted' AND s.lead_id IS NOT NULL AND l.assigned_to IS NULL))
          AND (@assigned_to IS NULL OR (s.import_status = 'Inserted' AND l.assigned_to = @assigned_to))
          AND (@search IS NULL OR s.meta_lead_id LIKE @search OR l.full_name LIKE @search
               OR l.email_address LIKE @search OR l.mobile_number LIKE @search
               OR JSON_VALUE(s.raw_json, '$.email') LIKE @search
               OR JSON_VALUE(s.raw_json, '$.phone_number') LIKE @search)`;

    return { request, from };
};

const ROW_COLUMNS = `
    s.stg_id, s.meta_lead_id, s.import_status, s.duplicate_reason, s.error_message,
    s.received_at, s.lead_id, ${FORM_ID} AS form_id,
    COALESCE(JSON_VALUE(s.raw_json, '$.form_name'), l.meta_form_name) AS form_name,
    ISNULL(l.full_name, LTRIM(RTRIM(CONCAT(JSON_VALUE(s.raw_json, '$.first_name'), ' ',
           JSON_VALUE(s.raw_json, '$.last_name'))))) AS name,
    ISNULL(l.mobile_number, JSON_VALUE(s.raw_json, '$.phone_number')) AS phone,
    ISNULL(l.email_address, JSON_VALUE(s.raw_json, '$.email')) AS email,
    l.lead_number, l.assigned_to, au.name AS assigned_to_name, c.name AS campaign_name,
    l.campaign_country, l.meta_platform, l.meta_ad_name, l.meta_adset_name, l.meta_campaign_name,
    l.first_name, l.middle_name, l.last_name, l.alt_phone_number, l.alt_email, l.remark, l.source,
    s.raw_json`;

// Contact details and Meta ids have their own columns; everything else on a form is a question.
const NOT_QUESTIONS = new Set([
    "id", "created_time", "ad_id", "ad_name", "adset_id", "adset_name", "campaign_id", "campaign_name",
    "form_id", "form_name", "is_organic", "platform", "inbox_url", "first_name", "last_name", "full_name",
    "phone_number", "work_phone_number", "email", "_crm_campaign_type", "_crm_campaign_country"
]);

const questionsOf = (rawJson) => {
    try {
        return Object.entries(JSON.parse(rawJson))
            .filter(([key, value]) => !NOT_QUESTIONS.has(key) && value !== null && String(value).trim() !== "");
    } catch {
        return [];
    }
};

/** Drops the raw JSON and adds `answers`: the form's answers keyed by normalized question. */
const withAnswers = ({ raw_json, ...row }) => ({
    ...row,
    answers: Object.fromEntries(questionsOf(raw_json).map(([key, value]) => [normalizeRebuttalKey(key), String(value)]))
});

export const listLeads = handle("listLeads", async (req, res, pool) => {
    const page = Math.max(1, parsePositiveInt(req.query.page) || 1);
    const size = Math.min(100, parsePositiveInt(req.query.page_size) || 25);
    const { request, from } = filteredLeads(req, pool);

    const [rows, total] = await Promise.all([
        request.input("skip", sql.Int, (page - 1) * size).input("size", sql.Int, size).query(`
            SELECT ${ROW_COLUMNS} ${from}
            ORDER BY s.stg_id DESC
            OFFSET @skip ROWS FETCH NEXT @size ROWS ONLY`),
        filteredLeads(req, pool).request.query(`SELECT COUNT(*) AS n ${filteredLeads(req, pool).from}`)
    ]);

    return res.json({
        success: true,
        data: rows.recordset.map(withAnswers),
        pagination: { page, page_size: size, total: total.recordset[0].n }
    });
});

const EXPORT_LIMIT = 50000;

/** Every row matching the table's filters (not just one page), for download. */
export const exportLeads = handle("exportLeads", async (req, res, pool) => {
    const { request, from } = filteredLeads(req, pool);
    // Optional `limit`: only the newest N leads (never more than the export cap).
    const limit = Math.min(EXPORT_LIMIT, parsePositiveInt(req.query.limit) || EXPORT_LIMIT);
    const rows = await request.query(`
        SELECT TOP (${limit}) ${ROW_COLUMNS} ${from}
        ORDER BY s.stg_id DESC`);
    return res.json({ success: true, data: rows.recordset.map(withAnswers), truncated: rows.recordset.length >= limit && limit === EXPORT_LIMIT });
});

/** Leads Marketing added by hand (source "Marketing"), newest first, so they can be found and edited. */
export const listAddedLeads = handle("listAddedLeads", async (req, res, pool) => {
    const rows = await pool.request().query(`
        SELECT TOP (50) l.lead_id, l.lead_number, l.full_name AS name, l.first_name, l.middle_name, l.last_name,
               l.mobile_number AS phone, l.alt_phone_number, l.email_address AS email, l.alt_email, l.remark, l.source,
               l.created_at, l.assigned_to, au.name AS assigned_to_name, l.campaign_type, l.campaign_country
        FROM dbo.Leads l
        LEFT JOIN dbo.Users au ON au.id = l.assigned_to
        WHERE l.source = 'Marketing'
        ORDER BY l.lead_id DESC`);
    return res.json({ success: true, data: rows.recordset });
});

/**
 * Every question that has appeared on a form (webhook leads) or is a campaign field, for the
 * table's "add column" search. key = normalized question; label keeps Meta's wording ("?" included).
 */
export const listQuestionColumns = handle("listQuestionColumns", async (req, res, pool) => {
    const [raw, fields] = await Promise.all([
        pool.request().query("SELECT raw_json FROM dbo.Meta_Leads_Staging"),
        pool.request().query("SELECT field_key, label FROM dbo.CampaignFields WHERE is_active = 1")
    ]);

    const columns = new Map();
    const words = (text) => {
        const spaced = text.replace(/_+/g, " ").replace(/\s+/g, " ").trim();
        return spaced.charAt(0).toUpperCase() + spaced.slice(1);
    };
    raw.recordset.forEach(({ raw_json }) => questionsOf(raw_json).forEach(([key]) => {
        const id = normalizeRebuttalKey(key);
        const entry = columns.get(id) ?? { key: id, label: words(key), count: 0 };
        entry.count += 1;
        // prefer the wording that kept its question mark
        if (key.endsWith("?")) { entry.label = words(key); entry.question = true; }
        columns.set(id, entry);
    }));
    // a field you named yourself wins over Meta's wording
    fields.recordset.forEach((f) => {
        const entry = columns.get(f.field_key) ?? { key: f.field_key, label: f.label, count: 0 };
        // a field keeps the name you gave it; the "?" Meta used is added back if you left it out
        entry.label = entry.question && !f.label.trim().endsWith("?") ? `${f.label.trim()}?` : f.label;
        columns.set(f.field_key, entry);
    });

    return res.json({ success: true, data: [...columns.values()].map(({ question, ...c }) => c).sort((a, b) => a.label.localeCompare(b.label)) });
});

/** Every CRM campaign with the Meta forms attached to it and how many leads came through each. */
export const listCampaignForms = handle("listCampaignForms", async (req, res, pool) => {
    const [maps, counts] = await Promise.all([
        pool.request().query(`
            SELECT mapping_id, campaign_id, form_id, form_name, created_at
            FROM dbo.Meta_Form_Mappings ORDER BY mapping_id`),
        pool.request().query(`
            SELECT JSON_VALUE(raw_json, '$.form_id') AS form_id, import_status, COUNT(*) AS n
            FROM dbo.Meta_Leads_Staging GROUP BY JSON_VALUE(raw_json, '$.form_id'), import_status`)
    ]);

    const byForm = {};
    counts.recordset.forEach((r) => {
        byForm[r.form_id] ??= { received: 0, new_leads: 0, duplicates: 0 };
        byForm[r.form_id].received += r.n;
        if (r.import_status === "Inserted") byForm[r.form_id].new_leads += r.n;
        if (r.import_status === "Duplicate") byForm[r.form_id].duplicates += r.n;
    });

    return res.json({
        success: true,
        data: maps.recordset.map((m) => ({ ...m, ...(byForm[m.form_id] || { received: 0, new_leads: 0, duplicates: 0 }) }))
    });
});

/** Forms on the Facebook Page (live from Meta), each marked with the campaign it feeds. */
export const listMetaForms = handle("listMetaForms", async (req, res, pool) => {
    let forms;
    try {
        forms = await fetchPageForms({ force: req.query.refresh === "1" });
    } catch (error) {
        return bad(res, `Could not load forms from Meta: ${error.response?.data?.error?.message || error.message}`, 502);
    }

    const maps = (await pool.request().query(`
        SELECT M.form_id, C.name FROM dbo.Meta_Form_Mappings M JOIN dbo.Campaigns C ON C.campaign_id = M.campaign_id`)).recordset;
    const campaignOf = Object.fromEntries(maps.map((m) => [m.form_id, m.name]));

    return res.json({
        success: true,
        data: forms.map((f) => ({
            form_id: f.id, name: f.name, status: f.status, leads_count: f.leads_count ?? null,
            campaign: campaignOf[f.id] || null
        }))
    });
});

const cleanFormId = (value) => String(value ?? "").replace(/^f:/i, "").trim();

export const addForm = handle("addForm", async (req, res, pool) => {
    const campaignId = parsePositiveInt(req.params.id);
    const formId = cleanFormId(req.body?.form_id);
    if (!/^\d{8,25}$/.test(formId)) return bad(res, "Form ID must be the number from Meta (digits only)");

    const campaign = campaignId && (await pool.request().input("id", sql.Int, campaignId)
        .query("SELECT campaign_id, name, code FROM dbo.Campaigns WHERE campaign_id = @id")).recordset[0];
    if (!campaign) return bad(res, "Campaign not found", 404);

    const existing = (await pool.request().input("form", sql.NVarChar(50), formId).query(`
        SELECT C.name FROM dbo.Meta_Form_Mappings M JOIN dbo.Campaigns C ON C.campaign_id = M.campaign_id
        WHERE M.form_id = @form`)).recordset[0];
    if (existing) return bad(res, `This form already sends its leads to the ${existing.name} campaign`, 409);

    // Name is for display; fine if Meta can't be reached.
    let name = String(req.body?.form_name || "").trim() || null;
    if (!name) {
        try { name = (await fetchPageForms()).find((f) => f.id === formId)?.name || null; } catch { /* optional */ }
    }

    await pool.request()
        .input("campaign", sql.Int, campaign.campaign_id).input("form", sql.NVarChar(50), formId)
        .input("name", sql.NVarChar(255), name ? name.slice(0, 255) : null)
        .query("INSERT INTO dbo.Meta_Form_Mappings (campaign_id, form_id, form_name) VALUES (@campaign, @form, @name)");

    // Leads that arrived before this form was added are imported now.
    const released = await releaseHeldLeads(pool, formId, campaign.code, name);
    return res.status(201).json({ success: true, released });
});

export const removeForm = handle("removeForm", async (req, res, pool) => {
    const id = parsePositiveInt(req.params.id);
    const result = id && await pool.request().input("id", sql.Int, id)
        .query("DELETE FROM dbo.Meta_Form_Mappings WHERE mapping_id = @id");
    if (!id || !result.rowsAffected[0]) return bad(res, "Form not found", 404);
    return res.json({ success: true });
});
