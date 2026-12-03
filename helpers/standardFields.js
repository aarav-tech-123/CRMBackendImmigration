// Fields every campaign has (the columns of the lead sheet). A campaign may rename them (label only): they
// can't be deleted or change type, because search, assignment and import rely
// on them. importField = the importer's name for that column, if it reads one.
export const STANDARD_FIELDS = [
    { key: "lead_date", label: "Lead Date", importField: "lead_date" },
    { key: "meta_lead_id", label: "Id", importField: "meta_lead_id" },
    { key: "created_time", label: "Created Time", importField: "created_time" },
    { key: "meta_form_id", label: "Form Id", importField: "meta_form_id" },
    { key: "meta_form_name", label: "Form Name", importField: "meta_form_name" },
    { key: "meta_is_organic", label: "Is Organic", importField: "meta_is_organic" },
    { key: "meta_platform", label: "Platform", importField: "meta_platform" },
    { key: "nationality", label: "Nationality", importField: "nationality" },
    { key: "first_name", label: "First Name", importField: "first_name" },
    { key: "last_name", label: "Last Name", importField: "last_name" },
    { key: "mobile_number", label: "Phone Number", importField: "phone_number" },
    { key: "email_address", label: "Email", importField: "email" },
    { key: "alt_phone_number", label: "Work Phone Number", importField: "work_phone_number" },
    { key: "lead_status", label: "Lead Status" },
    { key: "assigned_to", label: "Assigned To", importField: "assigned_to" },
    { key: "disposition", label: "Disposition", importField: "disposition" },
    { key: "remark", label: "Remarks", importField: "remarks" }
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
