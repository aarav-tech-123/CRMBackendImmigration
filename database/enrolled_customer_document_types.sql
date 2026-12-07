-- Document types for enrolled customers' case documents (Documents tab upload dropdown).
-- Idempotent: a type is only inserted if its document_code does not exist yet.
-- Run on DEV first, then PROD.

INSERT INTO DocumentTypes (document_code, document_name, description, is_active, created_at)
SELECT v.document_code, v.document_name, v.description, 1, GETDATE()
FROM (VALUES
    (N'CV',                    N'CV',                     N'Applicant CV / resume'),
    (N'PASSPORT_COPY',         N'Scanned Passport Copy',  N'Scanned copy of the applicant''s passport'),
    (N'EDUCATION_CERTIFICATE', N'Education Certificate',  N'Education certificates / degree and transcripts'),
    (N'PCE_CONTRACT',          N'PCE Contract',           N'PCE contract'),
    (N'PCE_ASSESSMENT_REPORT', N'PCE Assessment Report',  N'PCE assessment report')
) AS v(document_code, document_name, description)
WHERE NOT EXISTS (SELECT 1 FROM DocumentTypes d WHERE d.document_code = v.document_code);
