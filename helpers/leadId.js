// Lead IDs are shown as "CI" + the lead's number (lead 106 -> CI106).
// The database key stays a plain number; this lets a search for "CI106" find it.

/** The lead_id a search like "CI106" or "ci 106" refers to, or null. */
export const parseLeadIdSearch = (search) => {
    const match = /^\s*CI\s*(\d{1,9})\s*$/i.exec(String(search ?? ""));
    return match ? parseInt(match[1], 10) : null;
};

/**
 * SQL to append to a search's OR conditions, e.g. " OR L.lead_id = 106".
 * The id is a validated integer, so it is safe to put straight into the query.
 */
export const leadIdSearchSql = (search, prefix = "") => {
    const id = parseLeadIdSearch(search);
    return id === null ? "" : ` OR ${prefix}lead_id = ${id}`;
};
