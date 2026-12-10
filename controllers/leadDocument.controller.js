import fs from "node:fs/promises";
import path from "node:path";
import { sql, poolPromise } from "../config/db.js";
import { createActivityLog } from "../helpers/activityLogs.js";
import { getRequestInfo } from "../helpers/requestInfo.js";
import { parsePositiveInt } from "../helpers/parsers.js";
import { relativeUploadPath, absoluteUploadPath } from "../middleware/upload.middleware.js";

// Documents attached to a lead (CV, passport copy, ...). Files are stored the
// same way as case documents; document types come from DocumentTypes with
// category = 'Lead'.

const unlinkQuietly = async (absPath) => {
  try {
    await fs.unlink(absPath);
  } catch (err) {
    if (err.code !== "ENOENT") console.error("[leadDocument] Failed to remove file:", absPath, err);
  }
};

/** The lead, if this user may work with it: SuperAdmin/Manager any, an Agent only their own or their center's. */
const findAccessibleLead = async (pool, leadId, user) => {
  const lead = (await pool.request().input("id", sql.Int, leadId)
    .query("SELECT lead_id, lead_number, assigned_to, center_code FROM Leads WHERE lead_id = @id")).recordset[0];
  if (!lead) return { error: { status: 404, message: "Lead not found." } };
  if (user?.role !== "Agent") return { lead };

  const me = (await pool.request().input("id", sql.Int, user.id)
    .query("SELECT center_code FROM Users WHERE id = @id")).recordset[0];
  const mine = lead.assigned_to === user.id || (me?.center_code && me.center_code === lead.center_code);
  return mine ? { lead } : { error: { status: 403, message: "You can't access this lead." } };
};

const SELECT = `
  d.lead_document_id, d.lead_id, d.document_type_id, d.document_name, d.original_file_name,
  d.stored_file_name, d.file_path, d.file_extension, d.file_size, d.version_number,
  d.remarks, d.uploaded_by, d.uploaded_at,
  dt.document_code, dt.document_name AS document_type_name,
  u.name AS uploaded_by_name
  FROM LeadDocuments d
  INNER JOIN DocumentTypes dt ON dt.document_type_id = d.document_type_id
  LEFT JOIN Users u ON u.id = d.uploaded_by
`;

// GET /:leadId
export const getLeadDocuments = async (req, res) => {
  const leadId = parsePositiveInt(req.params.leadId);
  if (!leadId) return res.status(400).json({ success: false, message: "A valid leadId is required." });
  try {
    const pool = await poolPromise;
    const { error } = await findAccessibleLead(pool, leadId, req.user);
    if (error) return res.status(error.status).json({ success: false, message: error.message });

    const result = await pool.request().input("lead_id", sql.Int, leadId)
      .query(`SELECT ${SELECT} WHERE d.lead_id = @lead_id ORDER BY d.uploaded_at DESC, d.lead_document_id DESC`);
    return res.status(200).json({ success: true, data: result.recordset });
  } catch (err) {
    console.error("[getLeadDocuments] Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch documents." });
  }
};

// POST /:leadId — multipart, file field "file", document_type_id, document_name?, remarks?
export const uploadLeadDocument = async (req, res) => {
  const leadId = parsePositiveInt(req.params.leadId);
  const discard = async () => req.file && unlinkQuietly(absoluteUploadPath(req.file.filename));

  if (!leadId) {
    await discard();
    return res.status(400).json({ success: false, message: "A valid leadId is required." });
  }
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'A file is required (field name "file").' });
  }

  const documentTypeId = parsePositiveInt(req.body?.document_type_id);
  if (!documentTypeId) {
    await discard();
    return res.status(400).json({ success: false, message: "A valid document_type_id is required." });
  }

  try {
    const pool = await poolPromise;
    const { lead, error } = await findAccessibleLead(pool, leadId, req.user);
    if (error) {
      await discard();
      return res.status(error.status).json({ success: false, message: error.message });
    }

    const type = (await pool.request().input("id", sql.Int, documentTypeId).query(
      "SELECT document_type_id, document_name FROM DocumentTypes WHERE document_type_id = @id AND is_active = 1 AND category = N'Lead'"
    )).recordset[0];
    if (!type) {
      await discard();
      return res.status(400).json({ success: false, message: "That document type can't be used on a lead." });
    }

    // Re-uploading the same type adds a new version rather than replacing the file.
    const nextVersion = (await pool.request()
      .input("lead_id", sql.Int, leadId).input("type", sql.Int, documentTypeId)
      .query("SELECT ISNULL(MAX(version_number), 0) + 1 AS v FROM LeadDocuments WHERE lead_id = @lead_id AND document_type_id = @type")).recordset[0].v;

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      const created = (await new sql.Request(transaction)
        .input("lead_id", sql.Int, leadId)
        .input("type", sql.Int, documentTypeId)
        .input("name", sql.NVarChar(255), String(req.body?.document_name || "").trim() || type.document_name)
        .input("original", sql.NVarChar(255), req.file.originalname)
        .input("stored", sql.NVarChar(255), req.file.filename)
        .input("path", sql.NVarChar(500), relativeUploadPath(req.file.filename))
        .input("ext", sql.VarChar(20), path.extname(req.file.originalname).toLowerCase())
        .input("size", sql.Int, req.file.size)
        .input("version", sql.Int, nextVersion)
        .input("remarks", sql.NVarChar(sql.MAX), req.body?.remarks || null)
        .input("by", sql.Int, req.user?.id ?? null)
        .query(`
          INSERT INTO LeadDocuments
            (lead_id, document_type_id, document_name, original_file_name, stored_file_name,
             file_path, file_extension, file_size, version_number, remarks, uploaded_by, uploaded_at)
          OUTPUT INSERTED.*
          VALUES (@lead_id, @type, @name, @original, @stored, @path, @ext, @size, @version, @remarks, @by, GETDATE())`)).recordset[0];

      const { ipAddress, userAgent } = getRequestInfo(req);
      await createActivityLog({
        transaction,
        leadId,
        userId: req.user?.id,
        activityType: "DOCUMENT_UPLOADED",
        entityType: "LEAD_DOCUMENT",
        entityId: created.lead_document_id,
        oldValue: null,
        newValue: `v${nextVersion}`,
        description: `Document "${created.document_name}" uploaded to lead ${lead.lead_number || leadId} (version ${nextVersion}).`,
        ipAddress,
        userAgent,
      });

      await transaction.commit();
      return res.status(201).json({ success: true, message: "Document uploaded successfully.", data: created });
    } catch (inner) {
      await transaction.rollback().catch(() => {});
      throw inner;
    }
  } catch (err) {
    await discard();
    console.error("[uploadLeadDocument] Error:", err);
    return res.status(500).json({ success: false, message: "Failed to upload document." });
  }
};

// DELETE /:leadId/:documentId
export const deleteLeadDocument = async (req, res) => {
  const leadId = parsePositiveInt(req.params.leadId);
  const documentId = parsePositiveInt(req.params.documentId);
  if (!leadId || !documentId) {
    return res.status(400).json({ success: false, message: "A valid leadId and documentId are required." });
  }
  try {
    const pool = await poolPromise;
    const { lead, error } = await findAccessibleLead(pool, leadId, req.user);
    if (error) return res.status(error.status).json({ success: false, message: error.message });

    const doc = (await pool.request().input("id", sql.Int, documentId).input("lead_id", sql.Int, leadId)
      .query("SELECT lead_document_id, document_name, stored_file_name FROM LeadDocuments WHERE lead_document_id = @id AND lead_id = @lead_id")).recordset[0];
    if (!doc) return res.status(404).json({ success: false, message: "Document not found for this lead." });

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      await new sql.Request(transaction).input("id", sql.Int, documentId)
        .query("DELETE FROM LeadDocuments WHERE lead_document_id = @id");
      const { ipAddress, userAgent } = getRequestInfo(req);
      await createActivityLog({
        transaction,
        leadId,
        userId: req.user?.id,
        activityType: "DOCUMENT_DELETED",
        entityType: "LEAD_DOCUMENT",
        entityId: documentId,
        oldValue: doc.document_name,
        newValue: null,
        description: `Document "${doc.document_name}" deleted from lead ${lead.lead_number || leadId}.`,
        ipAddress,
        userAgent,
      });
      await transaction.commit();
    } catch (inner) {
      await transaction.rollback().catch(() => {});
      throw inner;
    }

    await unlinkQuietly(absoluteUploadPath(doc.stored_file_name));
    return res.status(200).json({ success: true, message: "Document deleted successfully." });
  } catch (err) {
    console.error("[deleteLeadDocument] Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete document." });
  }
};
