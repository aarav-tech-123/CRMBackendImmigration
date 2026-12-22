import { sql, poolPromise } from "../config/db.js";

const PER_GROUP = 6;

// Escape LIKE wildcards in what the user typed.
const likeEscape = (s) => s.replace(/[\\%_[]/g, (c) => `\\${c}`);

/**
 * GET /search?q=
 * One search box for everything: leads (name, phone, email, lead number, campaign), cases (case number, client)
 * and, for SuperAdmin and Manager, team members. Every word typed must match something on the record.
 * What comes back is limited to what the caller may open: a SuperAdmin sees everything, a Manager their centre's
 * records plus their own, an Agent their own.
 */
export const universalSearch = async (req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  if (q.length < 2) {
    return res.status(200).json({ success: true, query: q, leads: [], cases: [], users: [] });
  }

  const { id: userId, role, center_code: centerCode } = req.user;
  const tokens = q.split(/\s+/).filter(Boolean).slice(0, 5);

  try {
    const pool = await poolPromise;

    // Build "every token matches one of these fields" for a set of columns.
    const matchAll = (request, fields, phoneFields = []) =>
      tokens
        .map((token, i) => {
          const name = `t${i}`;
          request.input(name, sql.NVarChar(120), `%${likeEscape(token)}%`);
          const parts = fields.map((f) => `${f} LIKE @${name} ESCAPE '\\'`);
          const digits = token.replace(/\D/g, "");
          // only a token that looks like a phone number is also compared with phone digits ("CAN-ATS0001" is not one)
          if (digits.length >= 3 && /^[\d+\-().\s]+$/.test(token)) {
            request.input(`d${i}`, sql.NVarChar(40), `%${digits}%`);
            phoneFields.forEach((f) =>
              parts.push(`REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${f}, '+', ''), ' ', ''), '-', ''), '(', ''), ')', '') LIKE @d${i}`),
            );
          }
          // "CI2132" is how a lead's ID is shown in the CRM
          const ci = token.match(/^ci(\d+)$/i);
          if (ci && fields.includes("l.lead_number")) {
            request.input(`ci${i}`, sql.Int, Number(ci[1]));
            parts.push(`l.lead_id = @ci${i}`);
          }
          return `(${parts.join(" OR ")})`;
        })
        .join(" AND ");

    const scope = (request, alias) => {
      if (role === "SuperAdmin") return "1 = 1";
      request.input("userId", sql.Int, userId);
      if (role === "Manager") {
        request.input("centerCode", sql.VarChar(50), centerCode ?? "");
        return `(${alias}.assigned_to = @userId OR ${alias}.center_code = @centerCode)`;
      }
      return `${alias}.assigned_to = @userId`;
    };

    const leadReq = pool.request();
    const leadWhere = matchAll(
      leadReq,
      ["l.full_name", "l.first_name", "l.last_name", "l.mobile_number", "l.alt_phone_number", "l.email_address", "l.alt_email", "l.lead_number", "l.meta_campaign_name"],
      ["l.mobile_number", "l.alt_phone_number"],
    );
    const leadScope = scope(leadReq, "l");

    const caseReq = pool.request();
    const caseWhere = matchAll(
      caseReq,
      ["c.case_number", "l.full_name", "l.first_name", "l.last_name", "l.mobile_number", "l.email_address", "l.lead_number", "ip.program_name"],
      ["l.mobile_number"],
    );
    const caseScope = scope(caseReq, "c");

    const userReq = pool.request();
    const canSearchUsers = role === "SuperAdmin" || role === "Manager";
    const userWhere = canSearchUsers ? matchAll(userReq, ["u.name", "u.email", "u.role"]) : "1 = 0";

    const [leads, cases, users] = await Promise.all([
      leadReq.query(`
        SELECT TOP (${PER_GROUP}) l.lead_id, l.lead_number, l.full_name, l.mobile_number, l.email_address,
               l.source, l.is_converted, l.assigned_to, au.name AS assigned_to_name, ls.status_name
        FROM Leads l
        LEFT JOIN Users au ON au.id = l.assigned_to
        LEFT JOIN LeadStatuses ls ON ls.id = l.lead_status
        WHERE (${leadWhere}) AND ${leadScope}
        ORDER BY l.lead_id DESC`),
      caseReq.query(`
        SELECT TOP (${PER_GROUP}) c.case_id, c.case_number, c.program_id, c.assigned_to, l.lead_id, l.full_name,
               ip.program_name, au.name AS assigned_to_name,
               st.stage_id, st.stage_name
        FROM ImmigrationCases c
        LEFT JOIN Leads l ON l.lead_id = c.lead_id
        LEFT JOIN ImmigrationPrograms ip ON ip.program_id = c.program_id
        LEFT JOIN Users au ON au.id = c.assigned_to
        OUTER APPLY (
          SELECT TOP 1 cs.stage_id, ws.stage_name FROM CaseStages cs
          JOIN WorkflowStages ws ON ws.stage_id = cs.stage_id
          WHERE cs.case_id = c.case_id ORDER BY cs.created_at DESC, cs.case_stage_id DESC
        ) st
        WHERE (${caseWhere}) AND ${caseScope}
        ORDER BY c.case_id DESC`),
      canSearchUsers
        ? userReq.query(`
            SELECT TOP (${PER_GROUP}) u.id, u.name, u.email, u.role
            FROM Users u WHERE ${userWhere} ORDER BY u.name`)
        : Promise.resolve({ recordset: [] }),
    ]);

    return res.status(200).json({
      success: true,
      query: q,
      leads: leads.recordset,
      cases: cases.recordset,
      users: users.recordset,
    });
  } catch (error) {
    console.error("universalSearch Error:", error);
    return res.status(500).json({ success: false, message: "Search failed." });
  }
};
