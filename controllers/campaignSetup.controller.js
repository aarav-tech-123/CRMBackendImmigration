// Countries, campaigns and their lead fields (managed by SuperAdmin).
import { sql, poolPromise } from "../config/db.js";
import { parsePositiveInt } from "../helpers/parsers.js";
import { normalizeCampaignType, normalizeRebuttalKey } from "../helpers/leadCampaigns.js";
import { FIELD_TYPES, checkAnswer, parseOptions } from "../helpers/campaignFields.js";
import { STANDARD_FIELDS, parseStandardLabels } from "../helpers/standardFields.js";

const text = (value) => String(value ?? "").trim();
const bad = (res, message, status = 400) => res.status(status).json({ success: false, message });

const handle = (name, fn) => async (req, res) => {
    try {
        await fn(req, res, await poolPromise);
    } catch (error) {
        if (/Invalid object name/i.test(error.message)) {
            return bad(res, "Campaign tables are missing: run database/campaign_setup_schema.sql", 503);
        }
        if (/UNIQUE|duplicate key/i.test(error.message)) {
            return bad(res, "That name is already in use", 409);
        }
        console.error(`[campaignSetup.${name}]`, error);
        return bad(res, "Something went wrong", 500);
    }
};

/** True if the campaign has renamed a standard field to this. */
const isStandardName = async (pool, campaignId, label) => {
    const row = (await pool.request().input("id", sql.Int, campaignId)
        .query("SELECT standard_labels FROM Campaigns WHERE campaign_id = @id")).recordset[0];
    return Object.values(parseStandardLabels(row?.standard_labels))
        .some((other) => normalizeRebuttalKey(other) === normalizeRebuttalKey(label));
};

/** Options for dropdown / multi_select: unique, non-blank, no commas. */
const cleanOptions = (input) => {
    const list = (Array.isArray(input) ? input : []).map(text).filter(Boolean);
    return [...new Set(list)];
};

const optionProblem = (type, options) => {
    if (type !== "dropdown" && type !== "multi_select") return null;
    if (options.length === 0) return "Add at least one option";
    if (options.some((o) => o.includes(","))) return "Options cannot contain commas";
    return null;
};

/** Saved answers on this campaign's leads that would not fit the given type / options. */
const misfitAnswers = async (pool, code, key, type, options) => {
    const answers = await pool.request()
        .input("code", sql.NVarChar(50), code).input("key", sql.NVarChar(100), key)
        .query(`
            SELECT DISTINCT R.a AS answer
            FROM Leads L
            CROSS APPLY OPENJSON(CASE WHEN ISJSON(L.rebuttals) = 1 THEN L.rebuttals END)
                WITH (q NVARCHAR(300) '$.question', a NVARCHAR(MAX) '$.answer') R
            WHERE L.campaign_type = @code AND R.q = @key AND R.a IS NOT NULL AND R.a <> ''`);
    return answers.recordset
        .map((r) => r.answer)
        .filter((answer) => checkAnswer({ field_type: type, options }, answer).error);
};

const misfitMessage = (misfits) =>
    `Can't use this: saved answers would not fit (e.g. "${misfits.slice(0, 3).join('", "')}")`;

export const getSetup = handle("getSetup", async (req, res, pool) => {
    const [countries, campaigns, fields] = await Promise.all([
        pool.request().query("SELECT country_id, name, is_active FROM Countries ORDER BY name"),
        pool.request().query(`
            SELECT C.campaign_id, C.country_id, CO.name AS country_name, C.name, C.code, C.is_active, C.standard_labels
            FROM Campaigns C JOIN Countries CO ON CO.country_id = C.country_id
            ORDER BY CO.name, C.name`),
        pool.request().query(`
            SELECT field_id, campaign_id, field_key, label, field_type, options, is_required, sort_order
            FROM CampaignFields WHERE is_active = 1 ORDER BY sort_order, field_id`)
    ]);

    return res.json({
        success: true,
        data: {
            countries: countries.recordset,
            campaigns: campaigns.recordset.map((c) => ({
                ...c,
                standard_labels: parseStandardLabels(c.standard_labels),
                fields: fields.recordset
                    .filter((f) => f.campaign_id === c.campaign_id)
                    .map((f) => ({ ...f, options: parseOptions(f.options) }))
            }))
        }
    });
});

export const createCountry = handle("createCountry", async (req, res, pool) => {
    const name = text(req.body?.name);
    if (!name || name.length > 100) return bad(res, "Country name is required (max 100 characters)");

    const result = await pool.request().input("name", sql.NVarChar(100), name)
        .query("INSERT INTO Countries (name) OUTPUT INSERTED.* VALUES (@name)");
    return res.status(201).json({ success: true, data: result.recordset[0] });
});

export const updateCountry = handle("updateCountry", async (req, res, pool) => {
    const id = parsePositiveInt(req.params.id);
    const found = id && (await pool.request().input("id", sql.Int, id)
        .query("SELECT * FROM Countries WHERE country_id = @id")).recordset[0];
    if (!found) return bad(res, "Country not found", 404);

    const name = req.body?.name === undefined ? found.name : text(req.body.name);
    if (!name || name.length > 100) return bad(res, "Country name is required (max 100 characters)");
    const isActive = req.body?.is_active === undefined ? found.is_active : Boolean(req.body.is_active);

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
        await new sql.Request(transaction)
            .input("id", sql.Int, id).input("name", sql.NVarChar(100), name).input("active", sql.Bit, isActive)
            .query("UPDATE Countries SET name = @name, is_active = @active WHERE country_id = @id");

        // Leads store the country by name, so a rename carries over to them.
        if (name !== found.name) {
            await new sql.Request(transaction)
                .input("old", sql.NVarChar(100), found.name).input("name", sql.NVarChar(100), name)
                .query("UPDATE Leads SET campaign_country = @name WHERE campaign_country = @old");
        }
        await transaction.commit();
    } catch (error) {
        await transaction.rollback();
        throw error;
    }
    return res.json({ success: true });
});

export const createCampaign = handle("createCampaign", async (req, res, pool) => {
    const name = text(req.body?.name);
    const countryId = parsePositiveInt(req.body?.country_id);
    if (!name || name.length > 100) return bad(res, "Campaign name is required (max 100 characters)");

    const country = countryId && (await pool.request().input("id", sql.Int, countryId)
        .query("SELECT name FROM Countries WHERE country_id = @id")).recordset[0];
    if (!country) return bad(res, "Select a country");

    const duplicate = await pool.request()
        .input("name", sql.NVarChar(100), name).input("country", sql.Int, countryId)
        .query("SELECT 1 AS x FROM Campaigns WHERE name = @name AND country_id = @country");
    if (duplicate.recordset.length) return bad(res, "This country already has a campaign with that name", 409);

    // The code is what leads store; it is made once and never changes.
    const base = (normalizeCampaignType(`${name} ${country.name}`) || "CAMPAIGN").slice(0, 45);
    const taken = new Set((await pool.request().query("SELECT code FROM Campaigns")).recordset.map((r) => r.code));
    let code = base;
    for (let n = 2; taken.has(code); n++) code = `${base}_${n}`;

    const result = await pool.request()
        .input("country", sql.Int, countryId).input("name", sql.NVarChar(100), name).input("code", sql.NVarChar(50), code)
        .query("INSERT INTO Campaigns (country_id, name, code) OUTPUT INSERTED.* VALUES (@country, @name, @code)");
    return res.status(201).json({ success: true, data: result.recordset[0] });
});

export const updateCampaign = handle("updateCampaign", async (req, res, pool) => {
    const id = parsePositiveInt(req.params.id);
    const found = id && (await pool.request().input("id", sql.Int, id)
        .query("SELECT * FROM Campaigns WHERE campaign_id = @id")).recordset[0];
    if (!found) return bad(res, "Campaign not found", 404);

    const name = req.body?.name === undefined ? found.name : text(req.body.name);
    if (!name || name.length > 100) return bad(res, "Campaign name is required (max 100 characters)");
    const isActive = req.body?.is_active === undefined ? found.is_active : Boolean(req.body.is_active);

    // standard_labels: { key: "New name" }; blank or null goes back to the default.
    const labels = parseStandardLabels(found.standard_labels);
    const changes = req.body?.standard_labels;
    if (changes !== undefined) {
        const fields = (await pool.request().input("id", sql.Int, id)
            .query("SELECT label FROM CampaignFields WHERE campaign_id = @id AND is_active = 1")).recordset;

        for (const [key, value] of Object.entries(changes || {})) {
            const standard = STANDARD_FIELDS.find((f) => f.key === key);
            if (!standard) return bad(res, `${key} is not a standard field`);

            const label = text(value);
            if (!label || label === standard.label) { delete labels[key]; continue; }
            if (label.length > 150 || !normalizeRebuttalKey(label)) return bad(res, "Enter a shorter name with letters or numbers");

            // Two fields with one name would make an import column ambiguous.
            const taken = [
                ...STANDARD_FIELDS.filter((f) => f.key !== key).map((f) => labels[f.key] ?? f.label),
                ...fields.map((f) => f.label)
            ];
            if (taken.some((other) => normalizeRebuttalKey(other) === normalizeRebuttalKey(label))) {
                return bad(res, `This campaign already has a field called "${label}"`, 409);
            }
            labels[key] = label;
        }
    }

    await pool.request()
        .input("id", sql.Int, id).input("name", sql.NVarChar(100), name).input("active", sql.Bit, isActive)
        .input("labels", sql.NVarChar(sql.MAX), Object.keys(labels).length ? JSON.stringify(labels) : null)
        .query("UPDATE Campaigns SET name = @name, is_active = @active, standard_labels = @labels WHERE campaign_id = @id");
    return res.json({ success: true });
});

export const createField = handle("createField", async (req, res, pool) => {
    const campaignId = parsePositiveInt(req.params.id);
    const label = text(req.body?.label);
    const type = req.body?.field_type;
    const options = cleanOptions(req.body?.options);
    const key = normalizeRebuttalKey(label).slice(0, 100);

    if (!campaignId) return bad(res, "Campaign not found", 404);
    if (!label || label.length > 150 || !key) return bad(res, "Field name is required");
    if (!FIELD_TYPES.includes(type)) return bad(res, "Select a field type");
    const problem = optionProblem(type, options);
    if (problem) return bad(res, problem);

    const existing = (await pool.request()
        .input("id", sql.Int, campaignId).input("key", sql.NVarChar(100), key)
        .query("SELECT field_id, is_active FROM CampaignFields WHERE campaign_id = @id AND field_key = @key")).recordset[0];
    if (existing?.is_active || (await isStandardName(pool, campaignId, label))) {
        return bad(res, "This campaign already has that field", 409);
    }

    // Leads may already hold an answer under this name (e.g. from an import).
    const campaign = (await pool.request().input("id", sql.Int, campaignId)
        .query("SELECT code FROM Campaigns WHERE campaign_id = @id")).recordset[0];
    if (!campaign) return bad(res, "Campaign not found", 404);
    const misfits = await misfitAnswers(pool, campaign.code, key, type, options);
    if (misfits.length) return bad(res, misfitMessage(misfits), 409);

    const request = pool.request()
        .input("id", sql.Int, campaignId).input("key", sql.NVarChar(100), key)
        .input("label", sql.NVarChar(150), label).input("type", sql.VarChar(20), type)
        .input("options", sql.NVarChar(sql.MAX), options.length ? JSON.stringify(options) : null)
        .input("required", sql.Bit, Boolean(req.body?.is_required));
    const nextOrder = "(SELECT ISNULL(MAX(sort_order), 0) + 1 FROM CampaignFields WHERE campaign_id = @id)";

    // Re-adding a deleted field brings it back, along with its saved answers.
    await request.query(existing
        ? `UPDATE CampaignFields SET label = @label, field_type = @type, options = @options,
               is_required = @required, is_active = 1, sort_order = ${nextOrder}
           WHERE campaign_id = @id AND field_key = @key`
        : `INSERT INTO CampaignFields (campaign_id, field_key, label, field_type, options, is_required, sort_order)
           SELECT @id, @key, @label, @type, @options, @required, ${nextOrder}`);

    return res.status(201).json({ success: true });
});

const findField = async (pool, id) => id && (await pool.request().input("id", sql.Int, id).query(`
    SELECT F.*, C.code FROM CampaignFields F JOIN Campaigns C ON C.campaign_id = F.campaign_id
    WHERE F.field_id = @id AND F.is_active = 1`)).recordset[0];

export const updateField = handle("updateField", async (req, res, pool) => {
    const id = parsePositiveInt(req.params.id);
    const field = await findField(pool, id);
    if (!field) return bad(res, "Field not found", 404);

    const body = req.body || {};
    const label = body.label === undefined ? field.label : text(body.label);
    const type = body.field_type === undefined ? field.field_type : body.field_type;
    const options = body.options === undefined ? parseOptions(field.options) : cleanOptions(body.options);
    const required = body.is_required === undefined ? field.is_required : Boolean(body.is_required);
    const sortOrder = Number.isInteger(body.sort_order) ? body.sort_order : field.sort_order;

    if (!label || label.length > 150) return bad(res, "Field name is required");
    if (!FIELD_TYPES.includes(type)) return bad(res, "Select a field type");
    const problem = optionProblem(type, options);
    if (problem) return bad(res, problem);

    if (label !== field.label && (await isStandardName(pool, field.campaign_id, label))) {
        return bad(res, "This campaign already has a field with that name", 409);
    }

    // Don't allow a type / option change that would make saved answers invalid.
    if (type !== field.field_type || body.options !== undefined) {
        const misfits = await misfitAnswers(pool, field.code, field.field_key, type, options);
        if (misfits.length) return bad(res, misfitMessage(misfits), 409);
    }

    await pool.request()
        .input("id", sql.Int, id).input("label", sql.NVarChar(150), label).input("type", sql.VarChar(20), type)
        .input("options", sql.NVarChar(sql.MAX), options.length ? JSON.stringify(options) : null)
        .input("required", sql.Bit, required).input("order", sql.Int, sortOrder)
        .query(`
            UPDATE CampaignFields
            SET label = @label, field_type = @type, options = @options, is_required = @required, sort_order = @order
            WHERE field_id = @id`);
    return res.json({ success: true });
});

export const deleteField = handle("deleteField", async (req, res, pool) => {
    const id = parsePositiveInt(req.params.id);
    if (!(await findField(pool, id))) return bad(res, "Field not found", 404);

    // Soft delete: answers already saved on leads are kept.
    await pool.request().input("id", sql.Int, id)
        .query("UPDATE CampaignFields SET is_active = 0 WHERE field_id = @id");
    return res.json({ success: true });
});
