// Latest note per lead for list views. Appended to a lead SELECT (alias L).
// Correlated subqueries so the surrounding FROM/WHERE (and counts) don't change.
const latestNote = (column, join = "") => `(
                    SELECT TOP 1 ${column} FROM Notes N ${join}
                    WHERE N.lead_id = L.lead_id
                    ORDER BY N.created_at DESC, N.note_id DESC
                )`;

export const LEAD_LATEST_NOTE_SELECT = [
    `${latestNote("N.note")} AS latest_note`,
    `${latestNote("N.created_at")} AS latest_note_at`,
    `${latestNote("U.name", "LEFT JOIN Users U ON U.id = N.user_id")} AS latest_note_by`
].join(",\n                ");
