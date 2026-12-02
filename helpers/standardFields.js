// Fields every campaign has. A campaign may rename them (label only): they
// can't be deleted or change type, because search, assignment and import rely
// on them. importField = the importer's name for that column, if it reads one.
export const STANDARD_FIELDS = [
    { key: "first_name", label: "First Name", importField: "first_name" },
    { key: "middle_name", label: "Middle Name" },
    { key: "last_name", label: "Last Name", importField: "last_name" },
    { key: "mobile_number", label: "Mobile Number", importField: "phone_number" },
    { key: "alt_phone_number", label: "Alternate Phone Number", importField: "work_phone_number" },
    { key: "email_address", label: "Email Address", importField: "email" },
    { key: "alt_email", label: "Alternate Email Address" },
    { key: "source", label: "Source" },
    { key: "english_proficiency_level", label: "English Proficiency Level", importField: "english_proficiency_level" },
    { key: "income_band_per_month", label: "Income Band (per month)", importField: "income_band" },
    { key: "remark", label: "Remark", importField: "remarks" },
    { key: "lead_status", label: "Lead Status", importField: "disposition" },
    { key: "center_code", label: "Center" },
    { key: "assigned_to", label: "Assigned To", importField: "assigned_to" }
];

/** Stored JSON -> { key: label }, ignoring anything unknown. */
export const parseStandardLabels = (json) => {
    try {
        const stored = JSON.parse(json || "{}") || {};
        return Object.fromEntries(
            STANDARD_FIELDS.filter(({ key }) => stored[key]).map(({ key }) => [key, String(stored[key])])
        );
    } catch {
        return {};
    }
};
