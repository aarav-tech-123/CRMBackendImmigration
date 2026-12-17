import crypto from "crypto";
import axios from "axios";
import { sql, poolPromise } from "../config/db.js";
import { loadCampaignByCode } from "../helpers/campaignFields.js";
import { normalizeCampaignType, normalizeRebuttalKey } from "../helpers/leadCampaigns.js";

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || "v21.0";
// Overridable so the webhook can be tested against a fake Graph API.
const GRAPH_BASE = process.env.META_GRAPH_BASE || "https://graph.facebook.com";
const LEAD_FIELDS =
    "created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform,field_data";

/**
 * Meta sends "2026-10-21T10:00:00+0000". Converted to UTC without an offset
 * ("2026-10-21T10:00:00") so SQL Server stores the real moment.
 */
const normalizeCreatedTime = (value) => {
    if (typeof value !== "string") return value;
    const fixed = value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const date = new Date(fixed);
    return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 19);
};

/**
 * Graph API returns answers as field_data: [{ name, values: [..] }].
 * Flatten to { name: "value" } so it has the same shape as the CSV export
 * and anything Meta adds later ends up in Leads.rebuttals automatically.
 */
const flattenGraphLead = (graphLead) => {
    const flat = {
        id: graphLead.id,
        created_time: normalizeCreatedTime(graphLead.created_time),
        ad_id: graphLead.ad_id,
        ad_name: graphLead.ad_name,
        adset_id: graphLead.adset_id,
        adset_name: graphLead.adset_name,
        campaign_id: graphLead.campaign_id,
        campaign_name: graphLead.campaign_name,
        form_id: graphLead.form_id,
        is_organic: graphLead.is_organic,
        platform: graphLead.platform
    };

    (graphLead.field_data || []).forEach((field) => {
        flat[field.name] = Array.isArray(field.values)
            ? field.values.join(", ")
            : field.values;
    });

    return flat;
};

/**
 * Only leads from campaigns whose name contains one of these words are kept
 * (case-insensitive, comma-separated). Defaults to "canucks"; set
 * META_CAMPAIGN_NAME_FILTER= (empty) to accept every campaign, e.g. for tests
 * (Meta's test leads have no campaign).
 */
const campaignKeywords = (process.env.META_CAMPAIGN_NAME_FILTER ?? "canucks")
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);

const isWantedCampaign = (lead) => {
    if (campaignKeywords.length === 0) return true;
    const name = String(lead.campaign_name || "").toLowerCase();
    return campaignKeywords.some((k) => name.includes(k));
};

/**
 * Which CRM campaign a Meta lead belongs to: "keyword=CAMPAIGN_CODE" pairs, matched
 * (case-insensitive) against the Meta campaign name and the form name, first match wins.
 * Default: anything with "canada" in it goes to the CANADA campaign.
 */
const campaignRules = (process.env.META_CAMPAIGN_MAP ?? "canada=CANADA")
    .split(",")
    .map((pair) => pair.split("="))
    .filter(([keyword, code]) => keyword?.trim() && code?.trim())
    .map(([keyword, code]) => ({ keyword: keyword.trim().toLowerCase(), code: normalizeCampaignType(code) }));

/** Answers usp_ImportMetaLeads reads by their exact Meta name; renaming them would lose the dedicated column. */
const KEYS_READ_BY_IMPORT = new Set([
    "income_band_(per_month)",
    "have_you_taken_an_approved_english_or_french_language_test?",
    "first_name", "last_name", "full_name", "phone_number", "work_phone_number", "email"
]);

/**
 * Tags the lead with a CRM campaign and its country (read by usp_ImportMetaLeads), and
 * tidies dropdown answers to the campaign's options: Meta sends "british_columbia",
 * the Province field lists "British Columbia".
 */
const tagCampaignByCode = async (pool, lead, code) => {
    lead._crm_campaign_type = code;
    const campaign = await loadCampaignByCode(pool, code);
    if (!campaign) return;
    if (!campaign.is_active) {
        console.warn(`Meta lead ${lead.id}: CRM campaign ${code} is inactive`);
    }
    lead._crm_campaign_country = campaign.country_name;

    for (const field of campaign.fields) {
        // Meta names questions like "what_is_your_profession?"; the campaign field is stored
        // as "what_is_your_profession". Rename the answer so the two match.
        const found = Object.keys(lead).find((k) => !KEYS_READ_BY_IMPORT.has(k) && normalizeRebuttalKey(k) === field.field_key);
        if (found && found !== field.field_key && lead[field.field_key] === undefined) {
            lead[field.field_key] = lead[found];
            delete lead[found];
        }

        if (field.field_type !== "dropdown" || !field.options.length) continue;
        const key = Object.keys(lead).find((k) => normalizeRebuttalKey(k) === field.field_key);
        if (!key || typeof lead[key] !== "string") continue;
        const squash = (v) => String(v).toLowerCase().replace(/[^a-z0-9]+/g, "");
        const option = field.options.find((o) => squash(o) === squash(lead[key]));
        if (option) lead[key] = option;
    }
};

/** Old behaviour (no mapping table): campaign picked by keyword from META_CAMPAIGN_MAP. */
const tagCampaign = async (pool, lead) => {
    const text = `${lead.campaign_name || ""} ${lead.form_name || ""}`.toLowerCase();
    const rule = campaignRules.find(({ keyword }) => text.includes(keyword));
    if (rule) await tagCampaignByCode(pool, lead, rule.code);
};

/** { form_id: campaign code } from the panel, or null if the mapping table is not there yet. */
export const loadFormMap = async (pool) => {
    try {
        const rows = (await pool.request().query(`
            SELECT M.form_id, C.code FROM dbo.Meta_Form_Mappings M
            JOIN dbo.Campaigns C ON C.campaign_id = M.campaign_id`)).recordset;
        return Object.fromEntries(rows.map((r) => [r.form_id, r.code]));
    } catch (error) {
        if (/Invalid object name/i.test(error.message)) return null;
        throw error;
    }
};

/** The Page's lead forms, cached for a few minutes. Names are best effort. */
let formsCache = { at: 0, forms: [] };
export const fetchPageForms = async ({ force = false } = {}) => {
    if (!force && Date.now() - formsCache.at < 10 * 60 * 1000 && formsCache.forms.length) return formsCache.forms;

    const token = process.env.META_PAGE_ACCESS_TOKEN;
    const page = process.env.META_PAGE_ID
        || (await axios.get(`${GRAPH_BASE}/${GRAPH_VERSION}/me`, { params: { fields: "id", access_token: token }, timeout: 15000 })).data.id;

    const forms = [];
    let url = `${GRAPH_BASE}/${GRAPH_VERSION}/${page}/leadgen_forms`;
    let params = { fields: "id,name,status,leads_count,created_time", limit: 100, access_token: token };
    while (url && forms.length < 1000) {
        const { data } = await axios.get(url, { params, timeout: 20000 });
        forms.push(...(data.data || []));
        url = data.paging?.next || null;
        params = undefined; // "next" already carries them
    }
    formsCache = { at: Date.now(), forms };
    return forms;
};

const formName = async (formId) => {
    try {
        return (await fetchPageForms()).find((f) => f.id === formId)?.name || null;
    } catch (error) {
        console.warn("Meta form names unavailable:", error.response?.data?.error?.message || error.message);
        return formsCache.forms.find((f) => f.id === formId)?.name || null;
    }
};

const fetchGraphLead = async (leadgenId) => {
    const { data } = await axios.get(
        `${GRAPH_BASE}/${GRAPH_VERSION}/${leadgenId}`,
        {
            params: {
                fields: LEAD_FIELDS,
                access_token: process.env.META_PAGE_ACCESS_TOKEN
            },
            timeout: 15000
        }
    );
    return data;
};

/** Writes one staging row per lead (raw JSON only; the procedure parses it). */
const stageLeads = async (pool, leads) => {
    const batchId = crypto.randomUUID();
    const transaction = new sql.Transaction(pool);

    await transaction.begin();
    try {
        for (const lead of leads) {
            await new sql.Request(transaction)
                .input("batch_id", sql.UniqueIdentifier, batchId)
                .input("raw_json", sql.NVarChar(sql.MAX), JSON.stringify(lead))
                .query(`
                    INSERT INTO dbo.Meta_Leads_Staging (batch_id, raw_json)
                    VALUES (@batch_id, @raw_json)
                `);
        }
        await transaction.commit();
    } catch (error) {
        await transaction.rollback();
        throw error;
    }

    return batchId;
};

/** Keeps a lead whose form is not mapped yet; imported once the form is added to a campaign. */
const holdLead = async (pool, lead) => {
    await pool.request()
        .input("id", sql.NVarChar(50), String(lead.id))
        .input("raw", sql.NVarChar(sql.MAX), JSON.stringify(lead))
        .query(`
            IF NOT EXISTS (SELECT 1 FROM dbo.Meta_Leads_Staging WHERE meta_lead_id = @id AND import_status = 'Unmapped')
                INSERT INTO dbo.Meta_Leads_Staging (raw_json, meta_lead_id, import_status)
                VALUES (@raw, @id, 'Unmapped')`);
};

/** After a form is added to a campaign: tag its held leads, then import them. */
export const releaseHeldLeads = async (pool, formId, code, name) => {
    const held = (await pool.request().input("form", sql.NVarChar(50), formId).query(`
        SELECT stg_id, raw_json FROM dbo.Meta_Leads_Staging
        WHERE import_status = 'Unmapped' AND JSON_VALUE(raw_json, '$.form_id') = @form`)).recordset;

    for (const row of held) {
        const lead = JSON.parse(row.raw_json);
        if (name) lead.form_name = name;
        await tagCampaignByCode(pool, lead, code);
        await pool.request().input("id", sql.BigInt, row.stg_id).input("raw", sql.NVarChar(sql.MAX), JSON.stringify(lead))
            .query("UPDATE dbo.Meta_Leads_Staging SET raw_json = @raw, import_status = 'Pending' WHERE stg_id = @id");
    }
    return held.length ? { released: held.length, ...(await processStaging(pool)) } : { released: 0 };
};

/** Parses, de-duplicates and inserts everything Pending in staging. */
const processStaging = async (pool) => {
    const result = await pool.request().execute("dbo.usp_ImportMetaLeads");

    const summary = { Inserted: 0, Duplicate: 0, Error: 0 };
    (result.recordset || []).forEach((row) => {
        summary[row.import_status] = row.cnt;
    });
    return summary;
};

/**
 * GET /meta/webhook - Meta's one-time subscription handshake.
 */
export const verifyMetaWebhook = (req, res) => {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    if (mode === "subscribe" && token && token === process.env.META_VERIFY_TOKEN) {
        return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
};

const isValidSignature = (req) => {
    const header = req.headers["x-hub-signature-256"];
    if (!header || !req.rawBody || !process.env.META_APP_SECRET) return false;

    const expected =
        "sha256=" +
        crypto
            .createHmac("sha256", process.env.META_APP_SECRET)
            .update(req.rawBody)
            .digest("hex");

    const a = Buffer.from(header);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * POST /meta/webhook - Meta "leadgen" events.
 * Event -> Graph API lead -> staging table -> usp_ImportMetaLeads -> Leads.
 * Returns 500 if a lead could not be staged so Meta retries; retries are
 * safe because meta_lead_id is de-duplicated.
 */
export const receiveMetaWebhook = async (req, res) => {
    if (!isValidSignature(req)) {
        return res.sendStatus(401);
    }

    try {
        const leadgenIds = [];
        (req.body.entry || []).forEach((entry) =>
            (entry.changes || []).forEach((change) => {
                if (change.field === "leadgen" && change.value?.leadgen_id) {
                    leadgenIds.push(change.value.leadgen_id);
                }
            })
        );

        if (leadgenIds.length === 0) {
            return res.sendStatus(200);
        }

        const pool = await poolPromise;
        const formMap = await loadFormMap(pool);
        const leads = [];
        for (const id of leadgenIds) {
            const lead = flattenGraphLead(await fetchGraphLead(id));

            if (formMap) {
                // Panel mode: the form decides the campaign.
                const code = formMap[String(lead.form_id)];
                lead.form_name = (await formName(String(lead.form_id))) || undefined;
                if (!code) {
                    await holdLead(pool, lead);
                    console.log(`Meta lead ${id} held: form ${lead.form_id} is not in any campaign`);
                    continue;
                }
                await tagCampaignByCode(pool, lead, code);
                leads.push(lead);
            } else if (isWantedCampaign(lead)) {
                await tagCampaign(pool, lead);
                leads.push(lead);
            } else {
                console.log(`Meta lead ${id} skipped (campaign: ${lead.campaign_name || "none"})`);
            }
        }

        if (leads.length === 0) {
            return res.sendStatus(200);
        }

        await stageLeads(pool, leads);
        res.sendStatus(200);

        // Respond first, import after; unprocessed rows stay Pending
        // and are picked up by the next webhook or POST /meta/leads/process.
        processStaging(pool).catch((err) =>
            console.error("Meta lead import failed:", err)
        );
    } catch (error) {
        console.error("Meta webhook error:", error.response?.data || error);
        return res.sendStatus(500);
    }
};

/**
 * POST /meta/leads/process - re-runs staging -> Leads for Pending rows.
 */
export const processPendingMetaLeads = async (req, res) => {
    try {
        const pool = await poolPromise;
        const summary = await processStaging(pool);
        return res.status(200).json({ success: true, ...summary });
    } catch (error) {
        console.error("Meta lead process error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to process staged Meta leads",
            error: error.message
        });
    }
};

/**
 * GET /meta/leads/staging?status=Error|Duplicate|Pending|Inserted
 */
export const listMetaStaging = async (req, res) => {
    try {
        const pool = await poolPromise;
        const result = await pool
            .request()
            .input("status", sql.VarChar(12), req.query.status || null)
            .query(`
                SELECT TOP (200)
                    stg_id, meta_lead_id, import_status, duplicate_reason,
                    lead_id, error_message, received_at, processed_at
                FROM dbo.Meta_Leads_Staging
                WHERE @status IS NULL OR import_status = @status
                ORDER BY stg_id DESC
            `);
        return res.status(200).json({ success: true, data: result.recordset });
    } catch (error) {
        console.error("Meta staging list error:", error);
        return res.status(500).json({ success: false, message: error.message });
    }
};
